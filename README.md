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
- Avisos automáticos: nova publicação de evento ou caravana; vencimento individual em 10 dias, 5 dias e no dia; ingresso disponível no dia da atividade, em horário de Brasília. Uma referência é gravada para evitar criação repetida do mesmo aviso. O processamento deve estar ativo no dia correspondente.
- E-mail e push: por padrão, são opcionais nas preferências de cada usuário; a caixa no app vem habilitada. O push depende da permissão do navegador, de HTTPS ou localhost, suporte do dispositivo e chaves VAPID. O e-mail precisa de SMTP configurado. Na ausência de configuração, as entregas de campanha ficam pendentes para tentativa posterior.
- E-mail da Auth (verificação e recuperação) usa um segredo interno separado e o mesmo SMTP. É uma chamada imediata, sem fila persistente: se o serviço ou SMTP estiver indisponível, esse e-mail não é entregue automaticamente depois. Os tokens não são registrados no log.

Para a instalação local, `VAPID_PUBLIC_KEY` e `VAPID_PRIVATE_KEY` já foram geradas em `.env.local`. Para outros ambientes, gere um par próprio com `npx web-push generate-vapid-keys`, guarde a chave privada apenas no servidor e preencha também `VAPID_SUBJECT` com um contato/URL válido. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` e `SMTP_FROM` conforme o provedor escolhido. Não há envio real de e-mail enquanto o SMTP não estiver configurado.

## Publicação e agendador

Nenhum ambiente publicado é alterado automaticamente. Crie o banco PostgreSQL separado e defina as variáveis de `.env.example` no ambiente de implantação da API de notificações; configure os segredos correspondentes nas outras APIs e as URLs dos frontends. Execute as migrations desse banco conscientemente, apontando `DATABASE_URL` para ele apenas durante o comando.

Em produção, não dependa do temporizador local em funções sem servidor. Configure um agendador externo recorrente para fazer `GET` ou `POST` em `/internal/jobs/tick` com `Authorization: Bearer <NOTIFICATIONS_JOB_SECRET>`. Use HTTPS, proteja o segredo e monitore falhas; sem esse agendador campanhas, lembretes e entregas não serão processados. A frequência deve ser compatível com o plano do provedor e com o volume esperado. O serviço processa lotes e tenta novamente falhas de envio; confirme a entrega real durante a homologação.

Para usar o Cron da Vercel, configure também `CRON_SECRET` com o mesmo valor de `NOTIFICATIONS_JOB_SECRET` e a rota do job em `vercel.json`. No plano Hobby, o Cron é limitado a uma execução por dia e não atende a campanhas com horário preciso; consulte os [limites oficiais](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing). Para envios mais frequentes, use um agendador compatível ou infraestrutura que mantenha um worker ativo.

## Verificação

```powershell
npm test -- --runInBand
npm run test:e2e
npm run test:integration:local
```

O teste e2e usa um schema PostgreSQL temporário próprio. Por padrão, ele usa o banco local de `.env.local`; `TEST_DATABASE_URL` pode apontar explicitamente para outro banco de testes. O teste de integração cria schemas temporários nas três APIs e exige os três PostgreSQL locais nas portas 5435, 5434 e 5437. Nenhum teste deve usar um banco produtivo.
