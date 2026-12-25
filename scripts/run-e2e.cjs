const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { prepareDatabase } = require('./test-database.cjs');
async function main() {
  const root = path.resolve(__dirname, '..');
  if (!process.env.TEST_DATABASE_URL) {
    if (!process.env.DATABASE_URL && fs.existsSync(path.join(root, '.env.local'))) process.loadEnvFile(path.join(root, '.env.local'));
    const candidate = new URL(process.env.DATABASE_URL || '');
    if (!['localhost', '127.0.0.1'].includes(candidate.hostname) || Number(candidate.port) !== 5437) throw new Error('Configure TEST_DATABASE_URL para um banco de testes.');
    process.env.TEST_DATABASE_URL = candidate.href;
  }
  const database = prepareDatabase(root);
  try {
    const result = spawnSync(process.execPath, [require.resolve('jest/bin/jest'), '--config', 'test/jest-e2e.json', '--runInBand'], {
      cwd: root, env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: database.url, JWT_SECRET: randomBytes(32).toString('hex'), THROTTLE_LIMIT: '100' }, stdio: 'inherit', windowsHide: true,
    });
    process.exitCode = result.status ?? 1;
  } finally { await database.dispose(); }
}
main().catch(() => { console.error('Falha no teste PostgreSQL. Verifique TEST_DATABASE_URL e os resultados acima.'); process.exitCode = 1; });
