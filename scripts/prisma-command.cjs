const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

async function main() {
  const root = path.resolve(__dirname, '..');
  const localEnv = path.join(root, '.env.local');
  if (!process.env.DATABASE_URL && fs.existsSync(localEnv)) process.loadEnvFile(localEnv);
  if (!process.env.DATABASE_URL) throw new Error('Defina DATABASE_URL ou configure .env.local.');
  if (!URL.canParse(process.env.DATABASE_URL)) throw new Error('DATABASE_URL inválida. Confira a URL do PostgreSQL de notificações.');
  const url = new URL(process.env.DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URL precisa ser do PostgreSQL de notificações.');
  const command = process.argv[2];
  if (!['deploy', 'status'].includes(command)) throw new Error('Comando inválido.');
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  try {
    // Conecte explicitamente para preservar o código de inicialização do Prisma.
    await prisma.$connect();
    const foreignTables = await prisma.$queryRaw`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN ('AuthUser', 'UserProfile', 'Evento', 'Caravana', 'Plano', 'Torcedor')`;
    if (foreignTables.length) throw new Error('Destino incompatível: este schema contém tabelas da Auth API ou da Brava API. Use um banco/schema separado para notificações.');
  } finally { await prisma.$disconnect(); }
  const result = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', command], { cwd: root, env: process.env, stdio: 'inherit', windowsHide: true });
  process.exitCode = result.status ?? 1;
}
main().catch(error => {
  const code = error.errorCode || error.code;
  const url = URL.canParse(process.env.DATABASE_URL) ? new URL(process.env.DATABASE_URL) : null;
  const local = url && ['localhost', '127.0.0.1'].includes(url.hostname) && url.port === '5437';
  if (code === 'P1001' || code === 'P1002') {
    console.error(local
      ? 'PostgreSQL de notificações indisponível na porta 5437. Inicie o Docker e execute docker compose --env-file .env.local up -d --wait db'
      : 'PostgreSQL de notificações indisponível. Confira o servidor, a porta e a conexão de rede.');
  } else if (code === 'P1000' || code === 'P1010') {
    console.error('Acesso ao banco de notificações recusado. Confira as credenciais e permissões.');
  } else if (code === 'P1003') {
    console.error('Banco de notificações não encontrado. Confira o nome do banco na DATABASE_URL.');
  } else if (/^(Destino incompatível|DATABASE_URL|Defina DATABASE_URL)/.test(error.message)) {
    console.error(error.message);
  } else {
    console.error('Não foi possível verificar o banco de notificações. Confira a configuração e a conexão.');
  }
  process.exitCode = 1;
});
