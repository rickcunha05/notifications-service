const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const path = require('node:path');

// Cada execução usa um schema novo. Nunca limpa tabelas do schema public.
function prepareDatabase(project, baseUrl = process.env.TEST_DATABASE_URL) {
  if (!baseUrl) throw new Error('Defina TEST_DATABASE_URL para um PostgreSQL de testes.');
  const url = new URL(baseUrl);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('TEST_DATABASE_URL deve ser PostgreSQL.');
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  url.searchParams.set('schema', schema);
  const resolver = createRequire(path.join(project, 'package.json'));
  const result = spawnSync(process.execPath, [resolver.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
    cwd: project, env: { ...process.env, DATABASE_URL: url.href }, encoding: 'utf8', windowsHide: true,
  });
  const dispose = async () => {
    const { PrismaClient } = resolver('@prisma/client');
    const prisma = new PrismaClient({ datasources: { db: { url: url.href } } });
    try { await prisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE'); }
    finally { await prisma.$disconnect(); }
  };
  if (result.status !== 0) throw new Error('Não foi possível aplicar migrations no schema de teste ' + schema + '. Verifique a conexão PostgreSQL.');
  return { url: url.href, dispose };
}
module.exports = { prepareDatabase };
