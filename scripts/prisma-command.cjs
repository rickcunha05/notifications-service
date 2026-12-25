const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

async function main() {
  const root = path.resolve(__dirname, '..');
  const localEnv = path.join(root, '.env.local');
  if (!process.env.DATABASE_URL && fs.existsSync(localEnv)) process.loadEnvFile(localEnv);
  if (!process.env.DATABASE_URL) throw new Error('Defina DATABASE_URL ou configure .env.local.');
  const url = new URL(process.env.DATABASE_URL);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URL precisa ser do PostgreSQL de notificações.');
  const command = process.argv[2];
  if (!['deploy', 'status'].includes(command)) throw new Error('Comando inválido.');
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  try {
    const foreignTables = await prisma.$queryRaw`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN ('AuthUser', 'UserProfile', 'Evento', 'Caravana', 'Plano', 'Torcedor')`;
    if (foreignTables.length) throw new Error('Destino incompatível: este schema contém tabelas da Auth API ou da Brava API. Use um banco/schema separado para notificações.');
  } finally { await prisma.$disconnect(); }
  const result = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', command], { cwd: root, env: process.env, stdio: 'inherit', windowsHide: true });
  process.exitCode = result.status ?? 1;
}
main().catch(error => { console.error(error.message?.startsWith('Destino incompatível') || error.message?.startsWith('DATABASE_URL') || error.message?.startsWith('Defina DATABASE_URL') ? error.message : 'Não foi possível verificar o banco de notificações. Confira a configuração e a conexão.'); process.exitCode = 1; });
