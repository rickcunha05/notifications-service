# Serviço de notificações — Brava Ilha

API NestJS/Prisma separada para campanhas, caixa de entrada, preferências, avisos automáticos, e-mail e push. A Auth API continua responsável pelas contas e a Brava API pelos planos e atividades; este serviço consulta as duas por interfaces internas autenticadas.

## Domínios oficiais

O serviço atende em `https://notifications.bravailha.com.br`. Em produção usa `AUTH_API_URL=https://auth.bravailha.com.br`, `BRAVA_API_URL=https://api.bravailha.com.br` e `FAN_APP_URL=https://areasocio.bravailha.com.br`. O CORS aceita o domínio raiz e os sites Área do Sócio, Admin e Loja. Em Preview, os três sites usam o prefixo `dev-`.

## Ambiente local

Requisitos: Node.js 22.17 ou superior na versão 22, npm, Docker e as três APIs. Esta API usa a porta 3002 e um PostgreSQL próprio na porta 5437. A porta 5436 pertence ao PostgreSQL da Sports API. Os projetos Auth e Brava usam suas configurações locais existentes.

1. Copie `.env.example` para `.env.local` e configure os valores. Nunca envie esse arquivo ou senhas ao repositório. Defina `NOTIFICATIONS_DB_PASSWORD` e use a mesma senha na `DATABASE_URL`. Na instalação já preparada neste computador, os arquivos locais necessários já foram preenchidos.
2. O mesmo `NOTIFICATIONS_INTERNAL_SECRET` deve existir nas três APIs. Use outro segredo para `NOTIFICATIONS_JOB_SECRET` e um terceiro para `NOTIFICATIONS_AUTH_EMAIL_SECRET`, todos aleatórios e com pelo menos 32 caracteres. O último também deve ser configurado na Auth API com `NOTIFICATIONS_SERVICE_URL=http://127.0.0.1:3002`.
3. Se você já usa o banco local, ajuste a porta da `DATABASE_URL` em `.env.local` para `5437` e mantenha as credenciais atuais. O comando `up` abaixo preserva o volume existente.
4. No PowerShell, no diretório deste serviço:

```powershell
npm install
docker compose --env-file .env.local up -d db
npm run prisma:deploy
npm run prisma:status
npm run start:dev
```

As migrations usam `DATABASE_URL` do ambiente atual ou, se ausente, de `.env.local`. O comando recusa schemas que contenham tabelas identificadoras das APIs de autenticação e módulos. As APIs Auth e Brava precisam estar em execução para as rotas autenticadas e os processamentos funcionarem. `NOTIFICATIONS_LOCAL_WORKER=true` executa o processamento local a cada 15 segundos, sem precisar de outro terminal. Swagger: `http://localhost:3002/docs`.

No fan e no admin, configure `VITE_NOTIFICATIONS_API_URL=http://localhost:3002` em desenvolvimento. No build publicado, informe a URL HTTPS própria da API de notificações e gere novo build de cada frontend. Não coloque senhas, segredos internos, senha SMTP nem chave VAPID privada em variáveis `VITE_`.

## Banco e dados antigos

O PostgreSQL de notificações deve ser independente do schema da Auth e do schema da Brava API. As migrations novas estão em `prisma/migrations`. O banco `prisma/dev.db` e as migrations anteriores estão preservados em `prisma/legacy-sqlite-migrations`. Eles não são importados automaticamente: os identificadores antigos não correspondem, por si só, aos usuários atuais. Se esses registros forem necessários, primeiro é preciso conferir e mapear cada destinatário, sem misturar os bancos.

## Canais e comportamento

- Caixa de entrada: cada usuário autenticado acessa e marca apenas suas próprias notificações. A categoria pode ser configurada no perfil.
- Campanhas: o admin cria rascunho, escolhe um dos ícones disponíveis (o escudo da Brava é o padrão), agenda, segmenta por associação/plano/setor e acompanha o processamento. O público é consultado no momento do disparo. `Público processado` não significa que todos os canais foram entregues; acompanhe as contagens por canal. O cancelamento interrompe envios futuros; uma mensagem já entregue não pode ser recolhida.
- Para novas publicações de eventos, a Core informa os planos permitidos. Uma lista vazia inclui todos os cadastrados elegíveis. Uma lista preenchida limita o aviso aos sócios regulares daqueles planos. O envio respeita as preferências de cada conta. Caravanas continuam restritas a sócios. O público das campanhas manuais continua sob controle do Admin.
- Os avisos automáticos cobrem a publicação de eventos e caravanas, o bolão, o vencimento individual em 10 dias, 5 dias e no dia, além da liberação do ingresso no dia da atividade. O calendário segue o horário de Brasília.

### Destinos e bolão

Em **Ao clicar, abrir**, selecione Eventos ou Caravanas. O Admin consulta `GET /admin/notificacoes/destinos?destination=eventos` ou `caravanas` e permite manter a lista ou vincular um UUID em `targetId`. A API valida a publicação e o tipo na Core ao salvar e agendar. Avisos automáticos de novas publicações já incluem o vínculo. O Fan abre os detalhes pelo parâmetro `id` e avisa caso a publicação tenha sido removida. Campanhas antigas sem identificador abrem a lista.

A fila existente consulta a Core com o segredo interno, sem outro agendador. O diagnóstico de `GET /internal/jobs/check` inclui `checks.bolao`. O processamento usa dois passos independentes.

- `POST /internal/notificacoes/bolao` informa o próximo jogo em aberto e filtra os IDs dos sócios aptos que ainda não palpitaram. Há um aviso de abertura e um no último dia por partida. Se a primeira consulta ocorrer na véspera, só o último aviso é gerado. Antes do push, o serviço verifica novamente a elegibilidade. O jogo fecha à meia-noite de Brasília.
- `GET /internal/notificacoes/bolao/resultados` fornece apenas acertos apurados com lançamento correspondente na carteira. Cada palpite tem uma chave única. A fila retoma a consulta após falhas e só avança o marcador ao completar todas as páginas. O aviso usa a quantidade creditada pela Core e nunca altera o saldo.

Os avisos do bolão usam o grupo de atividades, no sino e no push, e abrem `/app/jogos/{jogoId}/ingressos`. Os resultados individuais não são campanhas coletivas. Publicar a Core primeiro, aplicar `20261229000200_destinos_bolao` no banco de Notificações juntamente com as migrations anteriores pendentes e atualizar Notificações, Fan e Admin. O marcador inicial evita avisos de créditos anteriores à migration. Rodar o diagnóstico sem processar a fila antes de ativar os envios.

- E-mail e push: por padrão, são opcionais nas preferências de cada usuário; a caixa no app vem habilitada. O push depende da permissão do navegador, de HTTPS ou localhost, suporte do dispositivo e chaves VAPID. O e-mail precisa de SMTP configurado. Na ausência de configuração, as entregas de campanha ficam pendentes para tentativa posterior.
- E-mail da Auth (verificação e recuperação) usa um segredo interno separado e o mesmo SMTP. É uma chamada imediata, sem fila persistente: se o serviço ou SMTP estiver indisponível, esse e-mail não é entregue automaticamente depois. Os tokens não são registrados no log.

O Fan usa **Perfil → Preferências de notificações**. Marque pelo menos uma categoria de push e toque em **Ativar notificações**. O app solicita a permissão no clique e envia a inscrição e as quatro preferências em `POST /me/notificacoes/dispositivos`. O campo opcional `items` segue o contrato de `POST /me/notificacoes/preferencias`. Se enviado, o servidor salva a assinatura e as preferências em uma transação. Desativar um aparelho mantém as escolhas da conta para os outros dispositivos. No iPhone e iPad, abra o app pelo ícone adicionado à Tela de Início.

Para a instalação local, `VAPID_PUBLIC_KEY` e `VAPID_PRIVATE_KEY` já foram geradas em `.env.local`. Para outros ambientes, gere um par próprio com `npx web-push generate-vapid-keys`, guarde a chave privada apenas no servidor e preencha também `VAPID_SUBJECT` com um contato/URL válido. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` e `SMTP_FROM` conforme o provedor escolhido. Não há envio real de e-mail enquanto o SMTP não estiver configurado.

## Disparo imediato e recuperação

Quando a Core disponibiliza o ingresso de um jogo, publica um evento ou caravana ou confirma créditos do bolão, ela chama `POST /internal/jobs/imediato`. O cabeçalho `x-notifications-key` usa `NOTIFICATIONS_INTERNAL_SECRET` do mesmo ambiente. O corpo contém `tipo` e `id`, mais `publicadoEm` em ISO UTC para eventos e caravanas. O serviço consulta os dados na Core. A requisição não transporta PDF, texto livre nem destinatários. HTTP 202 indica aceite para processamento.

O botão **Enviar agora** do Admin também dispara o processamento após salvar a campanha. Rascunhos, envios futuros, vencimentos, liberação diária do QR Code e abertura ou fechamento do bolão seguem o agendamento. A tentativa imediata prioriza o sino e o push. O e-mail continua na fila.

O processamento em segundo plano usa `waitUntil` nas funções da Vercel. O envio tenta até cinco dispositivos por lote em paralelo e limita o início de novos lotes por tempo. Mantenha o GitHub Actions habilitado para recuperar operações interrompidas, processar o restante do público e repetir entregas pendentes. A confirmação à Core registra a persistência do aviso. O status de envio do push indica aceite pelo provedor, sem confirmar visualização no celular. A fila abandona uma entrega após cinco tentativas com erro.

Publique primeiro Notificações e depois a Core. Não há migration nova para o disparo imediato. Na Core, o destino padrão é `https://notifications.bravailha.com.br` em Production e `https://dev-notifications.bravailha.com.br` em Preview. Confira `BRAVA_API_URL`, `AUTH_API_URL`, `FAN_APP_URL` e os segredos de cada ambiente em Notificações. Para desenvolvimento local, defina `NOTIFICATIONS_SERVICE_URL=http://127.0.0.1:3002` na Core. O segredo do agendador continua separado.

## Publicação e agendador

Nenhum ambiente publicado é alterado automaticamente. Crie o banco PostgreSQL separado e defina as variáveis de `.env.example` no ambiente de implantação da API de notificações; configure os segredos correspondentes nas outras APIs e as URLs dos frontends. Execute as migrations desse banco conscientemente, apontando `DATABASE_URL` para ele apenas durante o comando.

O fluxo [Fila de notificações](.github/workflows/notificacoes.yml) chama a API de produção pelo GitHub Actions. O [Cron da Vercel Hobby](https://vercel.com/docs/cron-jobs/usage-and-pricing) permite apenas uma execução diária por tarefa. Deixe `NOTIFICATIONS_LOCAL_WORKER=false` na Vercel e evite manter dois agendadores ativos.

1. Publique a API e o fluxo na branch `master` de `rickcunha05/notifications-service`. A agenda começa desativada.
2. Em **Settings → Secrets and variables → Actions → Secrets**, cadastre `NOTIFICATIONS_JOB_SECRET` com o valor da mesma variável na API de produção, sem prefixo e sem aspas. O script adiciona o prefixo Bearer. Mantenha a chave do OneSignal e os segredos internos das APIs fora do Actions.
3. Em **Actions → Fila de notificações → Run workflow**, selecione `master` e deixe **Processar fila agora** desmarcado. O diagnóstico chama `GET /internal/jobs/check` e verifica o banco, a Auth, a Brava API e o acesso de leitura ao OneSignal. Nenhuma campanha é criada e a fila permanece intacta.
4. Confira os totais de campanhas e entregas prontas. Verifique também se há publicações desde a última coleta ou vencimentos e ingressos elegíveis hoje. Esses registros podem gerar avisos mesmo com a fila vazia. Os indicadores de existência podem incluir avisos já tratados. A entrega depende das preferências e dos dispositivos. O log do repositório público exibe apenas um resumo operacional.
5. Para liberar **envios reais**, em **Settings → Secrets and variables → Actions → Variables**, crie a variável de repositório `NOTIFICATIONS_SCHEDULE_ENABLED` com valor `true`. Para pausar os próximos envios manuais e agendados, troque para `false`. Uma execução já iniciada pode terminar.
6. Para antecipar um lote, abra uma nova execução em **Run workflow** na `master` e marque **Processar fila agora**. Isso processa a fila de produção, incluindo outras campanhas e avisos automáticos elegíveis. Confira o público e os canais antes de executar. Repetir um diagnóstico antigo mantém o modo de diagnóstico. Acompanhe a campanha no Admin e confira o recebimento no dispositivo.

A agenda solicita `POST /internal/jobs/tick` a cada cinco minutos, com até 10 páginas de campanhas e 50 tentativas de entrega por execução. O [GitHub Actions](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) pode atrasar execuções e desativa agendamentos em repositórios públicos após 60 dias sem atividade. Monitore o histórico e confirme o recebimento em um aparelho autorizado. O diagnóstico não comprova a entrega.

Para HTTP 401, confira a chave do agendador nos dois serviços. Para HTTP 404, confira a versão publicada da API. Se o diagnóstico indicar uma integração com falha, revise as variáveis da API e os logs da Vercel antes de ativar. Falhas parciais sinalizadas pelo processamento também deixam a execução em erro. Confira o estado da fila antes de repetir qualquer envio.

## Verificação

```powershell
npm test -- --runInBand
npm run test:agendador
npm run test:e2e
npm run test:integration:local
```

O teste e2e usa um schema PostgreSQL temporário próprio. Por padrão, ele usa o banco local de `.env.local`; `TEST_DATABASE_URL` pode apontar explicitamente para outro banco de testes. O teste de integração cria schemas temporários nas três APIs e exige os três PostgreSQL locais nas portas 5435, 5434 e 5437. Nenhum teste deve usar um banco produtivo.

## Push pelo OneSignal

Em produção, configure somente na API de notificações e no processo da fila:

- `PUSH_PROVIDER=onesignal`
- `FAN_APP_URL=https://areasocio.bravailha.com.br`
- `ONESIGNAL_APP_ID=b43036fb-0612-47fc-b7e6-4c38885aaec6`
- `ONESIGNAL_API_KEY` com a chave privada do aplicativo, armazenada como segredo.

Aplique `npm run prisma:deploy` no banco de notificações e gere o cliente Prisma. Publique o Fan e a API. O Fan descobre o App ID em `GET /me/notificacoes/canais`. Confira se `/push/onesignal/OneSignalSDKWorker.js` retorna JavaScript via HTTPS no próprio domínio. O PWA mantém o service worker da raiz. O agendador continua sendo necessário para processar a fila.

O usuário escolhe as categorias em Perfil → Preferências de notificações e ativa o dispositivo novamente, inclusive se já usava VAPID. A API confere a inscrição no OneSignal e só persiste os IDs necessários, sem token do navegador. Os POSTs autenticados `/me/notificacoes/onesignal`, `/verificar` e `/remover` (os dois últimos sob a mesma rota) registram, conferem e removem o vínculo. O envio é individual pelo ID da inscrição e usa o ID da entrega para deduplicar tentativas. O status enviada indica aceite pelo provedor.

Use `PUSH_PROVIDER=webpush` e as chaves VAPID em desenvolvimento ou para voltar ao fluxo anterior. Nunca reutilize credenciais de produção em preview. Cada domínio requer seu próprio app no OneSignal. Processe a fila pendente antes de mudar de provedor. Entregas antigas destinadas ao provedor anterior são canceladas na execução. O sino e o e-mail independem da troca.

## Acompanhamento no Admin

- `GET /admin/notificacoes/operacao?page=1` retorna o último ciclo concluído pelo agendador, falhas por etapa, total de entregas pendentes ou em processamento e paginadas com falha definitiva. Somente o primeiro ciclo após a publicação inicia o registro. A tela sinaliza intervalos acima de 15 minutos. Um disparo imediato não atualiza o relógio da rotina.
- `POST /admin/notificacoes/entregas/:id/repetir` aceita somente uma falha definitiva sem envio nem cancelamento. O retorno 202 significa nova tentativa registrada. A entrega original volta à fila com tentativas reiniciadas e é processada imediatamente quando possível. As preferências continuam sendo verificadas. Um conflito devolve 409.
- Somente o Admin master consulta a fila e repete entregas. As permissões para criar e listar campanhas permanecem independentes. O painel lê os 20 ciclos com falha mais recentes dos últimos 30 dias, registrados a partir desta versão. Os resultados omitem destinatários, conteúdo, dispositivos e detalhes técnicos. O identificador do operador e a hora da solicitação ficam em JobState com chave iniciada por `reenvio:`.
- Na Vercel, confira AUTH_API_URL, BRAVA_API_URL e FAN_APP_URL. Use os domínios oficiais auth, api e areasocio de bravailha.com.br em produção. Em Preview, use os equivalentes com prefixo dev- e um banco separado. A Auth usa NOTIFICATIONS_SERVICE_URL do mesmo ambiente.
