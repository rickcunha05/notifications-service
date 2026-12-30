const base = 'https://notifications.bravailha.com.br/internal/jobs/';
const count = value => Number.isSafeInteger(value) && value >= 0;

async function run(event, secret, request = fetch, options = {}) {
  if (!['schedule', 'workflow_dispatch'].includes(event)) throw new Error('Evento de execução inválido.');
  if (!secret || secret.length < 32 || /[\r\n]/.test(secret)) {
    throw new Error('Configure NOTIFICATIONS_JOB_SECRET nos segredos do GitHub Actions.');
  }
  const check = event === 'workflow_dispatch' && options.processar !== 'true';
  if (!check && options.enabled !== 'true') {
    throw new Error('Fila pausada. Confira NOTIFICATIONS_SCHEDULE_ENABLED antes de enviar.');
  }
  const response = await request(base + (check ? 'check' : 'tick'), {
    method: check ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + secret, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(270_000),
  }).catch(() => null);
  if (!response) throw new Error('Falha de conexão ou tempo limite na API de notificações.');
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error('API de notificações retornou HTTP ' + response.status + '.');
  }
  const data = await response.json().catch(() => null);
  if (check) {
    const failed = ['database', 'auth', 'core', 'activities', 'reminders', 'bolao', 'onesignal'].filter(k => data?.checks?.[k] !== true);
    if (failed.length) {
      // O log do Actions é público. Nunca inclua o corpo da resposta nem mensagens do Prisma.
      const sources = ['JobState', 'Campaign', 'Delivery', 'OneSignalSubscription'];
      const issues = Array.isArray(data?.databaseIssues) ? data.databaseIssues.filter(issue =>
        sources.includes(issue?.source) && typeof issue.code === 'string' &&
        /^(P\d{4}|missing_marker|invalid_marker|unknown)$/.test(issue.code)) : [];
      if (issues.some(issue => issue.source === 'JobState') && failed.includes('activities')) {
        failed[failed.indexOf('activities')] = 'activities (aguarda marcador)';
      }
      const details = issues.map(issue => issue.source + ' (' + issue.code + ')').join(', ');
      throw new Error('Verifique as integrações: ' + failed.join(', ') + '.' + (details ? ' Banco: ' + details + '.' : ''));
    }
    if (typeof data?.hasPublications !== 'boolean' || typeof data?.hasReminders !== 'boolean') {
      throw new Error('Diagnóstico incompleto.');
    }
  } else if (!Array.isArray(data?.failures) || data.failures.length) {
    const known = ['atividades', 'vencimentos', 'ingressos', 'ingressos-jogos', 'bolao', 'resultados-bolao', 'campanhas', 'entregas'];
    const failed = known.filter(k => Array.isArray(data?.failures) && data.failures.includes(k));
    throw new Error('Falha no processamento: ' + (failed.join(', ') || 'resposta inesperada') + '.');
  }
  if (!count(data?.campaigns) || !count(data?.deliveries)) throw new Error('Contadores inválidos.');
  if (check) {
    return 'Diagnóstico concluído. Nenhuma mensagem foi enviada nesta execução. Campanhas prontas: ' + data.campaigns +
      '. Entregas prontas: ' + data.deliveries + '. Publicações no intervalo: ' +
      (data.hasPublications ? 'sim' : 'não') + '. Vencimentos ou ingressos elegíveis hoje: ' +
      (data.hasReminders ? 'sim' : 'não') + '.';
  }
  return 'Páginas de campanhas processadas: ' + data.campaigns + '. Tentativas de entrega: ' + data.deliveries + '.';
}

if (require.main === module) {
  run(process.env.GITHUB_EVENT_NAME, process.env.NOTIFICATIONS_JOB_SECRET, fetch, {
    processar: process.env.PROCESSAR_FILA,
    enabled: process.env.NOTIFICATIONS_SCHEDULE_ENABLED,
  })
    .then(summary => console.log(summary))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { run };
