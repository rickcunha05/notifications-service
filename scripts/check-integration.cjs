const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { createRequire } = require('node:module');
const assert = require('node:assert/strict');
const notificationDir = path.resolve(__dirname, '..');
const parentDir = path.dirname(notificationDir);
const projects = [
  { name:'auth', dir:process.env.BRAVA_AUTH_DIR || path.join(parentDir,'auth_api'), port:5435, env:'.env' },
  { name:'brava', dir:process.env.BRAVA_MODULES_DIR || path.join(parentDir,'brava-app-api'), port:5434, env:'.env' },
  { name:'notificacoes', dir:notificationDir, port:5437, env:'.env.local' },
];
const running = []; const isolated = [];
const sportsDir = process.env.BRAVA_SPORTS_DIR;
if (sportsDir) {
  if (!process.env.TEST_DATABASE_URL) throw Error('Sports exige TEST_DATABASE_URL.');
  projects.push({ name: 'sports', dir: sportsDir });
}
function databaseUrl(p) {
  if (process.env.TEST_DATABASE_URL) {
    const test = new URL(process.env.TEST_DATABASE_URL);
    if (!['postgres:', 'postgresql:'].includes(test.protocol) || !['localhost','127.0.0.1'].includes(test.hostname)) throw Error('Use um PostgreSQL local de testes.');
    return test.href;
  }
  const text = fs.readFileSync(`${p.dir}/${p.env}`, 'utf8');
  const match = text.match(/^\s*DATABASE_URL\s*=\s*(.+)\s*$/m); if (!match) throw Error('DATABASE_URL local ausente.');
  const raw = match[1].trim().replace(/^['"]|['"]$/g,''); const url = new URL(raw);
  if (!['localhost','127.0.0.1'].includes(url.hostname) || Number(url.port)!==p.port) throw Error('O banco informado não é o destino local esperado.');
  return raw;
}
const freePort = () => new Promise((resolve,reject) => { const server = net.createServer(); server.listen(0,'127.0.0.1',() => { const port = server.address().port; server.close(()=>resolve(port)); }); server.on('error',reject); });
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
async function call(base,path,{token,key,method='GET',body,expected=200}={}) {
  const response = await fetch(base+path,{method,headers:{...(token?{authorization:`Bearer ${token}`} : {}),...(key?{'x-notifications-key':key}:{}),...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000)});
  if (response.status !== expected) { const text=await response.text(); throw Error(`${method} ${path}: esperado ${expected}, recebido ${response.status}. ${text.slice(0,400)}`); }
  return response.json();
}
async function start(p,port,env,health) {
  const child=spawn(process.execPath,['dist/main.js'],{cwd:p.dir,env:{...process.env,NODE_ENV:'test',HOST:'127.0.0.1',PORT:String(port),DATABASE_URL:p.db.url,...env},stdio:['ignore','ignore','pipe'],windowsHide:true});
  let errors=''; child.stderr.on('data',data=>{ errors+=String(data).slice(0,1000); }); running.push(child);
  const base=`http://127.0.0.1:${port}`;
  for (let n=0;n<60;n++) { if(child.exitCode!==null) throw Error(`${p.name} não iniciou. ${errors.slice(0,700)}`); try { if((await fetch(base+health,{signal:AbortSignal.timeout(1000)})).ok) return base; } catch{} await wait(300); }
  throw Error(`${p.name} não respondeu na inicialização.`);
}
async function criarPartida(sports, today) {
  const day = new Date(today + 'T12:00:00Z');
  day.setUTCDate(day.getUTCDate() + 2);
  const data = day.toISOString().slice(0, 10);
  const { jogoId } = await sports.jogo.create({ data: {
    referencia: 'qa-1', status: 'agendado', data,
    mandanteId: '20010', mandante: 'Sport', visitanteId: '20111', visitante: 'Visitante QA',
    edicao: { create: {
      fonte: 'CBF', competicao: 'serie-b', referencia: data.slice(0, 4), temporada: day.getUTCFullYear(),
      campeonato: 'Série B', estado: 'publicada', ultimaValida: new Date(),
    } },
  } });
  return jogoId;
}

async function validarBolao(sports, jogoId, brava, token, secret, tick, inbox, today) {
  const notices = async () => (await inbox()).items.filter(i => i.targetId === jogoId && i.category === 'bolao');
  assert.deepEqual((await notices()).map(i => i.title), ['Bolão aberto!']);
  const balance = async () => (await call(brava, '/me/pontos', { token })).saldo;
  const initial = await balance();
  const score = { golsMandante: 2, golsVisitante: 1 };
  await call(brava, '/bolao/' + jogoId + '/palpite', { method: 'PUT', token, body: score });
  const apurar = () => call(brava, '/internal/bolao/apurar', { method: 'POST', token: secret });
  await sports.jogo.update({ where: { jogoId }, data: { ...score, status: 'encerrado', data: today } });
  assert.equal((await apurar()).apurados, 0);
  assert.equal(await balance(), initial);
  await sports.jogo.update({ where: { jogoId }, data: { resultadoConfirmado: true } });
  assert.equal((await apurar()).apurados, 1);
  assert.equal((await apurar()).apurados, 0);
  assert.equal(await balance(), initial + 50);
  await tick();
  await tick();
  const wins = (await notices()).filter(i => i.title === 'Na mosca!');
  assert.equal(wins.length, 1);
  assert.match(wins[0].message, /50 pontos/);
  console.log('Sports, Core e fila aprovados com partida fictícia, resultado confirmado e crédito único.');
}
(async()=>{
 try {
  for(const p of projects) { const prepare=createRequire(`${p.dir}/package.json`)(`${p.dir}/scripts/test-database.cjs`).prepareDatabase; p.db=prepare(p.dir,databaseUrl(p)); isolated.push(p.db); }
  const [authPort,bravaPort,notificationsPort]=await Promise.all([freePort(),freePort(),freePort()]);
  const shared=randomBytes(32).toString('hex'), job=randomBytes(32).toString('hex'), jwt=randomBytes(32).toString('hex');
  const auth=await start(projects[0],authPort,{JWT_SECRET:jwt,NOTIFICATIONS_INTERNAL_SECRET:shared},'/health/live');
  const sportsKey = randomBytes(32).toString('hex');
  const apuracao = randomBytes(32).toString('hex');
  const sportsUrl = sportsDir && await start(projects[3],await freePort(),{SPORTS_INTERNAL_SECRET:sportsKey},'/health/live');
  const brava=await start(projects[1],bravaPort,{AUTH_API_URL:auth,NOTIFICATIONS_INTERNAL_SECRET:shared,THROTTLE_LIMIT:'1000',
    ...(sportsUrl && { SPORTS_API_URL:sportsUrl, SPORTS_INTERNAL_SECRET:sportsKey, BOLAO_APURACAO_SECRET:apuracao }),
  },'/health/live');
  const notifications=await start(projects[2],notificationsPort,{AUTH_API_URL:auth,BRAVA_API_URL:brava,NOTIFICATIONS_INTERNAL_SECRET:shared,NOTIFICATIONS_JOB_SECRET:job,NOTIFICATIONS_LOCAL_WORKER:'false',FAN_APP_URL:'http://localhost:5173'},'/health/live');
  const admin=await call(auth,'/public/auth/register',{method:'POST',body:{cpf:'87340000001',password:'Teste-forte-123',fullName:'Admin teste'},expected:201});
  const fan=await call(auth,'/public/auth/register',{method:'POST',body:{cpf:'87340000002',password:'Teste-forte-123',fullName:'Torcedor teste'},expected:201});
  const me=await call(auth,'/me',{token:admin.accessToken});
  const authPrisma=new (createRequire(`${projects[0].dir}/package.json`)('@prisma/client').PrismaClient)({datasources:{db:{url:projects[0].db.url}}});
  const bravaPrisma=new (createRequire(`${projects[1].dir}/package.json`)('@prisma/client').PrismaClient)({datasources:{db:{url:projects[1].db.url}}});
  const sports = sportsDir && new (createRequire(path.join(sportsDir, 'package.json'))('@prisma/client').PrismaClient)({
    datasources: { db: { url: projects[3].db.url } },
  });
  try {
   await authPrisma.authUser.update({where:{id:me.id},data:{rolesAdminJson:'["admin_master"]'}});
   await call(auth,'/internal/notificacoes/destinatarios',{expected:401});
   await call(brava,'/internal/notificacoes/atividades?type=evento&since=2026-01-01T00%3A00%3A00Z&until=2099-01-01T00%3A00%3A00Z',{expected:401});
   const plan=await call(brava,'/admin/planos',{method:'POST',token:admin.accessToken,expected:201,body:{nome:'Plano teste',descricao:'Plano de integração',precoCentavos:1000,periodicidade:'mensal',beneficios:['Vantagem teste'],pontosBonus:0,multiplicadorPontos:1,prioridadeEventos:false,prioridadeCaravanas:false,recomendado:false,status:'publicada'}});
   await call(brava,'/me/associacao',{method:'POST',token:fan.accessToken,body:{planoId:plan.id,planoVersao:plan.versao,versao:null}});
   const fanMe=await call(auth,'/me',{token:fan.accessToken});
   const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
   await bravaPrisma.associacao.updateMany({where:{torcedor:{authUserId:fanMe.id}},data:{vencimentoEm:today}});
   await call(brava,'/admin/eventos',{method:'POST',token:admin.accessToken,expected:201,body:{nome:'Evento integração',descricao:'Evento de teste',tipo:'Encontro',data:'2099-12-12',hora:'12:00',dataFim:'2099-12-12',horaFim:'15:00',local:'Sede',endereco:'Rua teste',capacidade:10,gratuito:true,precoCentavos:0,planosPermitidos:[],status:'publicada'}});
   await call(notifications,'/admin/notificacoes',{method:'POST',token:admin.accessToken,expected:201,body:{title:'Aviso de teste',message:'Mensagem da torcida de teste',category:'aviso',destination:'eventos',audience:{type:'socios'},channels:{app:true,push:false,email:false},scheduledAt:null,publicar:true}});
   // A Core guarda o próximo jogo em memória. Prepare a partida antes da primeira leitura.
   const jogoId = sports && await criarPartida(sports, today);
   const tick = async () => {
     const response = await call(notifications, '/internal/jobs/tick', { method: 'POST', token: job });
     if (sports) assert.deepEqual(response.failures, []);
   };
   for(let i=0;i<3;i++) await tick();
   const result=await call(notifications,'/me/notificacoes',{token:fan.accessToken});
   const titles=result.items.map(i=>i.title);
   for(const title of ['Aviso de teste','Seu plano vence hoje','Novo evento da torcida']) if(!titles.includes(title)) throw Error(`Notificação esperada ausente: ${title}.`);
   const again=await call(notifications,'/me/notificacoes',{token:fan.accessToken}); if(again.items.length!==result.items.length) throw Error('Notificações duplicadas.');
   if (sports) {
     const inbox = () => call(notifications, '/me/notificacoes', { token: fan.accessToken });
     await validarBolao(sports, jogoId, brava, fan.accessToken, apuracao, tick, inbox, today);
   }
   console.log('Integração local entre Auth, Brava e Notificações: campanha, novo evento, vencimento, autorização e idempotência aprovados.');
  } finally { await sports?.$disconnect(); await authPrisma.$disconnect(); await bravaPrisma.$disconnect(); }
 } catch(err) { console.error('Falha na integração local:',err.message); process.exitCode=1; }
 finally { for(const child of running) child.kill(); await wait(500); for(const db of isolated.reverse()) await db.dispose(); }
})().catch(()=>{console.error('Falha ao finalizar teste integrado.');process.exitCode=1;});
