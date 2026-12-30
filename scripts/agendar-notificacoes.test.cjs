const { test } = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('./agendar-notificacoes.cjs');

const secret = 'chave-ficticia-para-o-teste-local'.repeat(2);
const checks = { database: true, auth: true, core: true, activities: true, reminders: true, bolao: true, onesignal: true };
const summary = { campaigns: 1, deliveries: 2 };
const active = { enabled: 'true' };

test('a execução manual somente verifica a configuração', async () => {
  let calls = 0;
  const message = await run('workflow_dispatch', secret, async (url, init) => {
    calls++;
    assert.equal(url, 'https://notifications.bravailha.com.br/internal/jobs/check');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer ' + secret);
    return Response.json({ checks, ...summary, hasPublications: true, hasReminders: false });
  }, { ...active, processar: 'false' });
  assert.equal(calls, 1);
  assert.match(message, /Nenhuma mensagem foi enviada/);
  assert.match(message, /Publicações no intervalo: sim/);
  assert.match(message, /ingressos elegíveis hoje: não/);
});

test('o agendamento processa exatamente um lote', async () => {
  const calls = [];
  const message = await run('schedule', secret, async (url, init) => {
    calls.push([url, init.method, init.redirect]);
    return Response.json({ ...summary, failures: [] });
  }, active);
  assert.deepEqual(calls, [['https://notifications.bravailha.com.br/internal/jobs/tick', 'POST', 'error']]);
  assert.match(message, /Tentativas de entrega: 2/);
});

test('a opção explícita de processar manualmente chama o mesmo lote da agenda', async () => {
  const calls = [];
  await run('workflow_dispatch', secret, async (url, init) => {
    calls.push([url, init.method, init.redirect]);
    return Response.json({ ...summary, failures: [] });
  }, { ...active, processar: 'true' });
  assert.deepEqual(calls, [['https://notifications.bravailha.com.br/internal/jobs/tick', 'POST', 'error']]);
});

test('uma fila pausada impede os dois tipos de envio e permite o diagnóstico', async () => {
  const unexpected = () => assert.fail('rede não esperada');
  await assert.rejects(run('schedule', secret, unexpected, { enabled: 'false' }), /pausada/);
  await assert.rejects(run('workflow_dispatch', secret, unexpected, { processar: 'true' }), /pausada/);
  await run('workflow_dispatch', secret, async (url, init) => {
    assert.equal(init.method, 'GET');
    return Response.json({ checks, ...summary, hasPublications: false, hasReminders: false });
  });
});

test('recusa evento desconhecido e segredos inválidos antes de fazer a chamada', async () => {
  const unexpected = () => assert.fail('rede não esperada');
  await assert.rejects(run('push', secret, unexpected), /Evento/);
  await assert.rejects(run('schedule', undefined, unexpected), /NOTIFICATIONS_JOB_SECRET/);
  await assert.rejects(run('schedule', secret + '\n', unexpected), /NOTIFICATIONS_JOB_SECRET/);
});

test('identifica a leitura com falha e omite informações fora da lista permitida', async () => {
  const request = async () => Response.json({
    checks: { ...checks, database: false, activities: false },
    databaseIssues: [
      { source: 'JobState', code: 'missing_marker' },
      { source: 'OneSignalSubscription', code: 'P2021', message: secret },
      { source: 'Campaign', code: secret }, { source: secret, code: 'P1001' },
    ],
  });
  await assert.rejects(run('workflow_dispatch', secret, request), error =>
    error.message.includes('aguarda marcador') && error.message.includes('OneSignalSubscription (P2021)') &&
    !error.message.includes(secret));
});

test('detecta falhas parciais e nunca expõe o corpo do erro', async () => {
  const invalid = data => async () => Response.json(data);
  await assert.rejects(run('workflow_dispatch', secret, invalid({ checks: { ...checks, auth: false } })), /auth/);
  await assert.rejects(run('schedule', secret, invalid({ ...summary, failures: ['ingressos'] }), active), /ingressos/);
  await assert.rejects(run('schedule', secret, invalid({ failures: [] }), active), /Contadores/);
  await assert.rejects(run('schedule', secret, async () => new Response(secret, { status: 401 }), active),
    error => error.message.includes('401') && !error.message.includes(secret));
  await assert.rejects(run('schedule', secret, async () => { throw new Error(secret); }, active), /Falha de conexão/);
});
