import { Test } from '@nestjs/testing';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import * as request from 'supertest';
import { createServer, Server } from 'node:http';
import { Db } from '../src/brava/db';
import { WorkerService } from '../src/brava/worker.service';

const mockSendMail = jest.fn().mockResolvedValue({ messageId: 'teste' });
const mockSendPush = jest.fn().mockResolvedValue({ statusCode: 201 });
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mockSendMail }) }));
jest.mock('web-push', () => ({ setVapidDetails: jest.fn(), sendNotification: (...args: unknown[]) => mockSendPush(...args) }));

describe('Notificações — segurança, entrega e agendamentos', () => {
  let app: NestFastifyApplication; let db: Db; let auth: Server; let brava: Server;
  const secret = 'internal-test-secret-aaaaaaaaaaaaaaaaaa'; const jobSecret = 'job-test-secret-bbbbbbbbbbbbbbbbbbbbbbb';
  const authHeader = (user: string) => `Bearer ${user}.token.assinatura`;
  const date = new Intl.DateTimeFormat('en-CA', { timeZone:'America/Sao_Paulo', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date());
  const extraDues: { associationId:string; userId:string; plan:string; due:string }[] = [];
  const users = [{ id:'fan-1', email:'fan@example.test', nome:'Ana', setor:'marketing' }, { id:'fan-2', email:'fan2@example.test', nome:'Bia', setor:null }];
  beforeAll(async () => {
    auth = createServer((req,res) => {
      res.setHeader('content-type','application/json');
      if (req.url === '/me') { const id = req.headers.authorization?.split(' ')[1]?.split('.')[0]; if (!['admin','fan-1','fan-2'].includes(id || '')) { res.writeHead(401).end('{}'); return; } res.end(JSON.stringify({ id, rolesAdmin: id === 'admin' ? ['admin'] : [] })); return; }
      if (req.headers['x-notifications-key'] !== secret) { res.writeHead(401).end('{}'); return; }
      if (req.url === '/internal/notificacoes/destinatarios') { res.end(JSON.stringify({ items:users, nextCursor:null })); return; }
      const id = req.url?.split('/').pop(); const user = users.find(u => u.id === id); if (!user) { res.writeHead(404).end('{}'); return; } res.end(JSON.stringify(user));
    });
    brava = createServer((req,res) => {
      res.setHeader('content-type','application/json');
      if (req.headers['x-notifications-key'] !== secret) { res.writeHead(401).end('{}'); return; }
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname === '/internal/notificacoes/associacoes') { res.end(JSON.stringify({ items: [{userId:'fan-1',active:true,planId:'c3b8319f-9c57-4ea7-a4ed-94545f243807'}] })); return; }
      if (url.pathname === '/internal/notificacoes/vencimentos') { res.end(JSON.stringify({ items:[{associationId:'assoc-1',userId:'fan-1',plan:'Brava',due:date}, ...extraDues],nextCursor:null })); return; }
      if (url.pathname === '/internal/notificacoes/ingressos') { res.end(JSON.stringify({ items:[{id:'ticket-1',userId:'fan-1',nome:'Evento teste',tipo:'evento'}],nextCursor:null })); return; }
      if (url.pathname === '/internal/notificacoes/associacao/assoc-1') { res.end(JSON.stringify({ active:true,userId:'fan-1',due:date })); return; }
      if (url.pathname === '/internal/notificacoes/ingresso/ticket-1') { res.end(JSON.stringify({ valid:true,userId:'fan-1' })); return; }
      if (url.pathname === '/internal/notificacoes/atividades') { res.end(JSON.stringify({ items:[],nextCursor:null })); return; }
      res.writeHead(404).end('{}');
    });
    await Promise.all([new Promise<void>(r=>auth.listen(0,'127.0.0.1',r)),new Promise<void>(r=>brava.listen(0,'127.0.0.1',r))]);
    process.env.AUTH_API_URL = `http://127.0.0.1:${(auth.address() as any).port}`;
    process.env.BRAVA_API_URL = `http://127.0.0.1:${(brava.address() as any).port}`;
    process.env.NOTIFICATIONS_INTERNAL_SECRET = secret; process.env.NOTIFICATIONS_JOB_SECRET = jobSecret;
    process.env.NOTIFICATIONS_AUTH_EMAIL_SECRET = 'auth-mail-secret-cccccccccccccccccccccccc';
    process.env.SMTP_HOST = 'smtp.example.test'; process.env.SMTP_FROM = 'brava@example.test'; process.env.FAN_APP_URL = 'https://fan.example.test';
    process.env.VAPID_PUBLIC_KEY = 'public-test-key'; process.env.VAPID_PRIVATE_KEY = 'private-test-key'; process.env.VAPID_SUBJECT = 'mailto:teste@example.test';
    const { BravaNotificationsModule } = await import('../src/brava/app.module');
    const module = await Test.createTestingModule({ imports:[BravaNotificationsModule] }).compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), {logger:false});
    await app.init(); await app.getHttpAdapter().getInstance().ready(); db = app.get(Db);
  });
  afterAll(async () => { await app?.close(); auth?.closeAllConnections(); brava?.closeAllConnections(); await Promise.all([new Promise<void>(r=>auth.close(()=>r())),new Promise<void>(r=>brava.close(()=>r()))]); });
  const campaign = { title:'Campanha teste',message:'Mensagem da torcida',category:'campanha',icon:'caravana',destination:'eventos',audience:{type:'socios'},channels:{app:true,email:true,push:true},scheduledAt:null,publicar:true };
  it('restringe acesso, respeita preferências, envia aos sócios e mantém leitura individual', async () => {
    await request(app.getHttpServer()).get('/me/notificacoes').expect(401);
    await request(app.getHttpServer()).post('/admin/notificacoes').set('Authorization',authHeader('fan-1')).send(campaign).expect(403);
    await request(app.getHttpServer()).get('/internal/jobs/tick').expect(401);
    const pref = ['atividades','ingressos','associacao','campanhas'].map(category => ({ category, app:true,email:true,push:true }));
    await request(app.getHttpServer()).post('/me/notificacoes/preferencias').set('Authorization',authHeader('fan-1')).send({ items:pref }).expect(200);
    await request(app.getHttpServer()).post('/me/notificacoes/dispositivos').set('Authorization',authHeader('fan-1')).send({ endpoint:'https://127.0.0.1/segredo',keys:{p256dh:'a'.repeat(87),auth:'a'.repeat(22)} }).expect(400);
    await request(app.getHttpServer()).post('/me/notificacoes/dispositivos').set('Authorization',authHeader('fan-1')).send({ endpoint:'https://fcm.googleapis.com/fcm/send/test',keys:{p256dh:'a'.repeat(87),auth:'a'.repeat(22)} }).expect(200);
    const device = { endpoint: 'https://fcm.googleapis.com/fcm/send/test' };
    expect((await request(app.getHttpServer()).post('/me/notificacoes/dispositivos/verificar').set('Authorization',authHeader('fan-1')).send(device).expect(200)).body.subscribed).toBe(true);
    expect((await request(app.getHttpServer()).post('/me/notificacoes/dispositivos/verificar').set('Authorization',authHeader('fan-2')).send(device).expect(200)).body.subscribed).toBe(false);
    const created = await request(app.getHttpServer()).post('/admin/notificacoes').set('Authorization',authHeader('admin')).send(campaign).expect(201);
    await request(app.getHttpServer()).get('/internal/jobs/tick').set('Authorization',`Bearer ${jobSecret}`).expect(200);
    await request(app.getHttpServer()).get('/internal/jobs/tick').set('Authorization',`Bearer ${jobSecret}`).expect(200);
    const fan = await request(app.getHttpServer()).get('/me/notificacoes').set('Authorization',authHeader('fan-1')).expect(200);
    expect(fan.body.items).toHaveLength(3); expect(fan.body.unread).toBe(3);
    expect(mockSendMail).toHaveBeenCalled(); expect(mockSendPush).toHaveBeenCalled();
    const item = fan.body.items.find((n:any)=>n.title === campaign.title);
    expect(item.icon).toBe('caravana');
    expect(mockSendPush.mock.calls.some((args: unknown[]) => JSON.parse(args[1] as string).icon === 'caravana')).toBe(true);
    await request(app.getHttpServer()).patch(`/me/notificacoes/${item.id}/leitura`).set('Authorization',authHeader('fan-2')).send({ lida:true }).expect(404);
    await request(app.getHttpServer()).patch(`/me/notificacoes/${item.id}/leitura`).set('Authorization',authHeader('fan-1')).send({ lida:true }).expect(200);
    expect((await request(app.getHttpServer()).get('/me/notificacoes').set('Authorization',authHeader('fan-1')).expect(200)).body.unread).toBe(2);
    expect((await request(app.getHttpServer()).get('/me/notificacoes').set('Authorization',authHeader('fan-2')).expect(200)).body.items).toHaveLength(0);
    expect(await db.inboxNotification.count({ where:{ autoKey:{startsWith:'vencimento:'} } })).toBe(1);
    expect(await db.inboxNotification.count({ where:{ autoKey:{startsWith:'ingresso:'} } })).toBe(1);
    expect(await db.inboxNotification.count({ where:{ campaignId:created.body.id } })).toBe(1);
    expect((await request(app.getHttpServer()).get('/admin/notificacoes').set('Authorization',authHeader('admin')).expect(200)).body.items[0].deliveries.length).toBeGreaterThan(0);
  });
  it('permite editar, programar e cancelar rascunhos sem dispará-los', async () => {
    const created = await request(app.getHttpServer()).post('/admin/notificacoes').set('Authorization',authHeader('admin')).send({...campaign,publicar:false}).expect(201);
    const { publicar, ...draft } = campaign;
    await request(app.getHttpServer()).put(`/admin/notificacoes/${created.body.id}`).set('Authorization',authHeader('admin')).send({...draft,title:'Novo título'}).expect(200);
    await request(app.getHttpServer()).post(`/admin/notificacoes/${created.body.id}/programar`).set('Authorization',authHeader('admin')).send({scheduledAt:new Date(Date.now()+86400000).toISOString()}).expect(200);
    await request(app.getHttpServer()).post(`/admin/notificacoes/${created.body.id}/cancelar`).set('Authorization',authHeader('admin')).send({}).expect(200);
    await request(app.getHttpServer()).get('/internal/jobs/tick').set('Authorization',`Bearer ${jobSecret}`).expect(200);
    expect(await db.inboxNotification.count({where:{campaignId:created.body.id}})).toBe(0);
  });
  it('exige segredo separado para e-mail transacional e não expõe seu conteúdo', async () => {
    const body = { to: 'pessoa@example.test', subject: 'Verificação', body: 'Token temporário de teste' };
    await request(app.getHttpServer()).post('/internal/auth/email').send(body).expect(401);
    await request(app.getHttpServer()).post('/internal/auth/email').set('Authorization', `Bearer ${jobSecret}`).send(body).expect(401);
    await request(app.getHttpServer()).post('/internal/auth/email').set('Authorization', `Bearer ${process.env.NOTIFICATIONS_AUTH_EMAIL_SECRET}`).send(body).expect(200);
    expect(mockSendMail).toHaveBeenCalledWith(expect.objectContaining({ to: body.to, subject: body.subject, text: body.body }));
  });
  it('gera avisos individuais aos 10 e 5 dias sem repetir ao reprocessar', async () => {
    const dateAfter = (days:number) => { const value = new Date(`${date}T12:00:00Z`); value.setUTCDate(value.getUTCDate()+days); return value.toISOString().slice(0,10); };
    extraDues.push({ associationId:'assoc-10', userId:'fan-1', plan:'Brava', due:dateAfter(10) }, { associationId:'assoc-5', userId:'fan-1', plan:'Brava', due:dateAfter(5) });
    const worker = app.get(WorkerService);
    await worker.automaticDue(); await worker.automaticDue();
    expect(await db.inboxNotification.count({ where:{ autoKey:{ startsWith:'vencimento:assoc-10:' } } })).toBe(1);
    expect(await db.inboxNotification.count({ where:{ autoKey:{ startsWith:'vencimento:assoc-5:' } } })).toBe(1);
    const rows = await db.inboxNotification.findMany({ where:{ autoKey:{ in:[`vencimento:assoc-10:${dateAfter(10)}:10`, `vencimento:assoc-5:${dateAfter(5)}:5`] } }, select:{ title:true } });
    expect(rows.map(row => row.title)).toEqual(expect.arrayContaining(['Seu plano vence em 10 dias', 'Seu plano vence em 5 dias']));
  });
});
