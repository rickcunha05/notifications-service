import { Test } from "@nestjs/testing";
import {
  FastifyAdapter,
  NestFastifyApplication,
} from "@nestjs/platform-fastify";
import * as request from "supertest";
import { createServer, Server } from "node:http";
import { Db } from "../src/brava/db";
import { WorkerService } from "../src/brava/worker.service";

const mockSendMail = jest.fn().mockResolvedValue({ messageId: "teste" });
const mockSendPush = jest.fn().mockResolvedValue({ statusCode: 201 });
const mockBackground: Promise<void>[] = [];
jest.mock("@vercel/functions", () => ({
  waitUntil: (task: Promise<void>) => mockBackground.push(task),
}));
const finishDispatch = () => Promise.all(mockBackground.splice(0));
jest.mock("nodemailer", () => ({
  createTransport: () => ({ sendMail: mockSendMail }),
}));
jest.mock("web-push", () => ({
  setVapidDetails: jest.fn(),
  sendNotification: (...args: unknown[]) => mockSendPush(...args),
}));

describe("Notificações — segurança, entrega e agendamentos", () => {
  let app: NestFastifyApplication;
  let db: Db;
  let auth: Server;
  let brava: Server;
  const secret = "internal-test-secret-aaaaaaaaaaaaaaaaaa";
  const jobSecret = "job-test-secret-bbbbbbbbbbbbbbbbbbbbbbb";
  const authHeader = (user: string) => `Bearer ${user}.token.assinatura`;
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const jogoId = "63b8319f-9c57-4ea7-a4ed-94545f243807";
  const activityId = "23b8319f-9c57-4ea7-a4ed-94545f243807";
  let etapa = "";
  let matchTickets: object[] = [];
  let recibos = 0;
  let failReceipt = false;
  let published = false;
  let evento: {
    id: string;
    nome: string;
    publicadoEm: string;
    planosPermitidos: string[];
  } | null = null;
  let publicationTime: string | null = null;
  let results: object[] = [];
  const extraDues: {
    associationId: string;
    userId: string;
    plan: string;
    due: string;
  }[] = [];
  const users = [
    { id: "fan-1", email: "fan@example.test", nome: "Ana", setor: "marketing" },
    { id: "fan-2", email: "fan2@example.test", nome: "Bia", setor: null },
  ];
  beforeAll(async () => {
    process.env.NOTIFICATIONS_LOCAL_WORKER = "false";
    auth = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/me") {
        const id = req.headers.authorization?.split(" ")[1]?.split(".")[0];
        if (!["master", "admin", "fan-1", "fan-2"].includes(id || "")) {
          res.writeHead(401).end("{}");
          return;
        }
        res.end(
          JSON.stringify({
            id,
            rolesAdmin:
              id === "master"
                ? ["admin_master"]
                : id === "admin"
                ? ["admin"]
                : [],
          }),
        );
        return;
      }
      if (req.headers["x-notifications-key"] !== secret) {
        res.writeHead(401).end("{}");
        return;
      }
      if (req.url === "/internal/notificacoes/destinatarios") {
        res.end(JSON.stringify({ items: users, nextCursor: null }));
        return;
      }
      const id = req.url?.split("/").pop();
      const user = users.find((u) => u.id === id);
      if (!user) {
        res.writeHead(404).end("{}");
        return;
      }
      res.end(JSON.stringify(user));
    });
    brava = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.headers["x-notifications-key"] !== secret) {
        res.writeHead(401).end("{}");
        return;
      }
      const url = new URL(req.url || "/", "http://localhost");
      if (url.pathname === "/internal/notificacoes/associacoes") {
        res.end(
          JSON.stringify({
            items: [
              {
                userId: "fan-1",
                active: true,
                planId: "c3b8319f-9c57-4ea7-a4ed-94545f243807",
              },
            ],
          }),
        );
        return;
      }
      if (url.pathname === "/internal/notificacoes/vencimentos") {
        res.end(
          JSON.stringify({
            items: [
              {
                associationId: "assoc-1",
                userId: "fan-1",
                plan: "Brava",
                due: date,
              },
              ...extraDues,
            ],
            nextCursor: null,
          }),
        );
        return;
      }
      if (url.pathname === "/internal/notificacoes/ingressos-jogos") {
        res.end(JSON.stringify({ items: matchTickets }));
        return;
      }
      if (
        url.pathname === "/internal/notificacoes/ingressos-jogos/confirmar" &&
        req.method === "POST"
      ) {
        recibos++;
        if (failReceipt) {
          res.writeHead(503).end();
          return;
        }
        res.end(JSON.stringify({ count: 1 }));
        return;
      }
      if (url.pathname === "/internal/notificacoes/ingressos") {
        res.end(
          JSON.stringify({
            items: [
              {
                id: "ticket-1",
                userId: "fan-1",
                nome: "Evento teste",
                tipo: "evento",
              },
            ],
            nextCursor: null,
          }),
        );
        return;
      }
      if (url.pathname === "/internal/notificacoes/associacao/assoc-1") {
        res.end(JSON.stringify({ active: true, userId: "fan-1", due: date }));
        return;
      }
      if (url.pathname === "/internal/notificacoes/ingresso/ticket-1") {
        res.end(JSON.stringify({ valid: true, userId: "fan-1" }));
        return;
      }
      if (url.pathname === "/internal/notificacoes/destinos") {
        res.end(
          JSON.stringify({
            items: [
              { id: activityId, nome: "Evento", data: date, hora: "19:00" },
            ],
          }),
        );
        return;
      }
      if (url.pathname === "/internal/notificacoes/atividades") {
        if (evento && url.searchParams.get("type") === "evento") {
          res.end(JSON.stringify({ items: [evento], nextCursor: null }));
          return;
        }
        const items =
          published && url.searchParams.get("type") === "caravana"
            ? [
                {
                  id: activityId,
                  nome: "Viagem",
                  destino: "Arena Fonte Nova · Salvador/BA",
                  publicadoEm: publicationTime ?? url.searchParams.get("until"),
                },
              ]
            : [];
        res.end(JSON.stringify({ items, nextCursor: null }));
        return;
      }
      if (url.pathname === "/internal/notificacoes/bolao") {
        res.end(
          JSON.stringify({
            rodada: etapa
              ? { etapa, jogoId, confronto: "Sport × Retrô" }
              : null,
            eligibleIds: ["fan-1"],
          }),
        );
        return;
      }
      if (url.pathname === "/internal/notificacoes/bolao/resultados") {
        res.end(JSON.stringify({ items: results, nextCursor: null }));
        return;
      }
      res.writeHead(404).end("{}");
    });
    await Promise.all([
      new Promise<void>((r) => auth.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => brava.listen(0, "127.0.0.1", r)),
    ]);
    process.env.AUTH_API_URL = `http://127.0.0.1:${
      (auth.address() as any).port
    }`;
    process.env.BRAVA_API_URL = `http://127.0.0.1:${
      (brava.address() as any).port
    }`;
    process.env.NOTIFICATIONS_INTERNAL_SECRET = secret;
    process.env.NOTIFICATIONS_JOB_SECRET = jobSecret;
    process.env.NOTIFICATIONS_AUTH_EMAIL_SECRET =
      "auth-mail-secret-cccccccccccccccccccccccc";
    process.env.SMTP_HOST = "smtp.example.test";
    process.env.SMTP_FROM = "brava@example.test";
    process.env.FAN_APP_URL = "https://fan.example.test";
    process.env.PUSH_PROVIDER = "webpush";
    process.env.VAPID_PUBLIC_KEY = "public-test-key";
    process.env.VAPID_PRIVATE_KEY = "private-test-key";
    process.env.VAPID_SUBJECT = "mailto:teste@example.test";
    const { BravaNotificationsModule } = await import(
      "../src/brava/app.module"
    );
    const module = await Test.createTestingModule({
      imports: [BravaNotificationsModule],
    }).compile();
    app = module.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
      { logger: false },
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    db = app.get(Db);
  });
  afterAll(async () => {
    await app?.close();
    auth?.closeAllConnections();
    brava?.closeAllConnections();
    await Promise.all([
      new Promise<void>((r) => auth.close(() => r())),
      new Promise<void>((r) => brava.close(() => r())),
    ]);
  });
  const campaign = {
    title: "Campanha teste",
    message: "Mensagem da torcida",
    category: "campanha",
    icon: "caravana",
    destination: "eventos",
    audience: { type: "socios" },
    channels: { app: true, email: true, push: true },
    scheduledAt: null,
    publicar: true,
  };
  it("verifica o agendador com segredo, sem gerar avisos nem avançar a fila", async () => {
    const check = () =>
      request(app.getHttpServer()).get("/internal/jobs/check");
    await check().expect(401);
    await check().set("Authorization", authHeader("admin")).expect(401);
    const previous = process.env;
    process.env = {
      ...previous,
      PUSH_PROVIDER: "onesignal",
      ONESIGNAL_APP_ID: "382827da-07cd-4251-b0f0-73481edb48d9",
      ONESIGNAL_API_KEY: "fixture",
      FAN_APP_URL: "https://dev-areasocio.bravailha.com.br",
    };
    const original = global.fetch;
    const calls: string[] = [];
    const spy = jest
      .spyOn(global, "fetch")
      .mockImplementation(async (url, init) => {
        if (!String(url).startsWith("https://api.onesignal.com/"))
          return original(String(url), init);
        calls.push(String(init?.method));
        return Response.json({ notifications: [] });
      });
    const state = () =>
      db.jobState.findUnique({ where: { key: "atividades:watermark" } });
    try {
      const before = await state();
      const result = await check()
        .set("Authorization", "Bearer " + jobSecret)
        .expect(200);
      expect(result.body).toEqual({
        checks: {
          database: true,
          auth: true,
          core: true,
          activities: true,
          reminders: true,
          bolao: true,
          onesignal: true,
        },
        campaigns: 0,
        deliveries: 0,
        hasPublications: false,
        hasReminders: true,
      });
      process.env.NOTIFICATIONS_INTERNAL_SECRET = "incorreto";
      const failed = await check()
        .set("Authorization", "Bearer " + jobSecret)
        .expect(200);
      expect(failed.body.checks).toMatchObject({
        auth: false,
        core: false,
        activities: false,
        reminders: false,
      });
      expect(calls).toEqual(["GET", "GET"]);
      expect(await state()).toEqual(before);
      expect(await db.inboxNotification.count()).toBe(0);
      expect(await db.delivery.count()).toBe(0);
      expect(await db.campaign.count()).toBe(0);
      expect(mockSendMail).not.toHaveBeenCalled();
      expect(mockSendPush).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      process.env = previous;
    }
  });
  it("isola uma tabela ausente sem perder o marcador de atividades nem revelar o erro bruto", async () => {
    const check = () =>
      request(app.getHttpServer())
        .get("/internal/jobs/check")
        .set("Authorization", "Bearer " + jobSecret)
        .expect(200);
    // Somente no schema efêmero criado pelo teste.
    await db.$executeRaw`ALTER TABLE "OneSignalSubscription" RENAME TO "SubscriptionBackup"`;
    try {
      const { body } = await check();
      expect(body.databaseIssues).toEqual([
        { source: "OneSignalSubscription", code: "P2021" },
      ]);
      expect(body.checks).toMatchObject({ database: false, activities: true });
      expect(body).toMatchObject({
        campaigns: 0,
        deliveries: 0,
        hasPublications: false,
      });
    } finally {
      await db.$executeRaw`ALTER TABLE "SubscriptionBackup" RENAME TO "OneSignalSubscription"`;
    }
    const marker = jest
      .spyOn(db.jobState, "findUnique")
      .mockResolvedValueOnce(null);
    try {
      const { body } = await check();
      expect(body.databaseIssues).toEqual([
        { source: "JobState", code: "missing_marker" },
      ]);
      expect(body.checks).toMatchObject({ database: false, activities: false });
      expect(body.hasPublications).toBeNull();
    } finally {
      marker.mockRestore();
    }
  });
  it("ativa somente os grupos escolhidos e salva as preferências com o dispositivo", async () => {
    const auth = authHeader("fan-2");
    const root = "/me/notificacoes";
    const endpoint = "https://web.push.apple.com/teste-brava";
    const keys = { p256dh: "a".repeat(87), auth: "a".repeat(22) };
    const items = ["atividades", "ingressos", "associacao", "campanhas"].map(
      (category) => ({
        category,
        app: true,
        email: false,
        push: category === "atividades",
      }),
    );
    const post = (path: string, data: object) =>
      request(app.getHttpServer())
        .post(root + path)
        .set("Authorization", auth)
        .send(data);
    const subscribe = (list: typeof items) =>
      post("/dispositivos", { endpoint, keys, items: list });
    await subscribe(items.map((i) => ({ ...i, push: false }))).expect(400);
    await subscribe([...items.slice(0, 3), items[0]]).expect(400);
    expect(
      (await post("/dispositivos/verificar", { endpoint })).body.subscribed,
    ).toBe(false);
    await subscribe(items).expect(200);
    await subscribe(items).expect(200);
    await request(app.getHttpServer())
      .post(root + "/dispositivos")
      .set("Authorization", authHeader("fan-1"))
      .send({ endpoint, keys, items })
      .expect(409);
    expect(
      (await post("/dispositivos/verificar", { endpoint })).body.subscribed,
    ).toBe(true);
    const saved = await request(app.getHttpServer())
      .get(root + "/preferencias")
      .set("Authorization", auth)
      .expect(200);
    expect(saved.body.items).toEqual([
      ...items,
      { category: "marketing", app: false, push: false, email: false },
    ]);
    const promo = {
      category: "marketing",
      app: true,
      push: false,
      email: false,
    };
    await post("/preferencias", { items: [...items, promo] }).expect(200);
    await post("/preferencias", { items }).expect(200);
    await post("/preferencias", {
      items: [...items, { ...promo, app: false }],
    }).expect(200);
    expect(
      (
        await db.marketingPreferenceLog.findMany({
          where: { userId: "fan-2" },
          orderBy: { id: "asc" },
        })
      ).map((i) => i.app),
    ).toEqual([true, false]);
    await post("/dispositivos/remover", { endpoint }).expect(200);
    expect(
      (await post("/dispositivos/verificar", { endpoint })).body.subscribed,
    ).toBe(false);
    await post("/preferencias", {
      items: items.map((i) => ({ ...i, push: false })),
    }).expect(200);
  });
  it("restringe acesso, respeita preferências, envia aos sócios e mantém leitura individual", async () => {
    await request(app.getHttpServer()).get("/me/notificacoes").expect(401);
    await request(app.getHttpServer())
      .post("/admin/notificacoes")
      .set("Authorization", authHeader("fan-1"))
      .send(campaign)
      .expect(403);
    await request(app.getHttpServer()).get("/internal/jobs/tick").expect(401);
    const pref = [
      "atividades",
      "ingressos",
      "associacao",
      "campanhas",
      "marketing",
    ].map((category) => ({ category, app: true, email: true, push: true }));
    await request(app.getHttpServer())
      .post("/me/notificacoes/preferencias")
      .set("Authorization", authHeader("fan-1"))
      .send({ items: pref })
      .expect(200);
    await request(app.getHttpServer())
      .post("/me/notificacoes/dispositivos")
      .set("Authorization", authHeader("fan-1"))
      .send({
        endpoint: "https://127.0.0.1/segredo",
        keys: { p256dh: "a".repeat(87), auth: "a".repeat(22) },
      })
      .expect(400);
    await request(app.getHttpServer())
      .post("/me/notificacoes/dispositivos")
      .set("Authorization", authHeader("fan-1"))
      .send({
        endpoint: "https://fcm.googleapis.com/fcm/send/test",
        keys: { p256dh: "a".repeat(87), auth: "a".repeat(22) },
      })
      .expect(200);
    const device = { endpoint: "https://fcm.googleapis.com/fcm/send/test" };
    expect(
      (
        await request(app.getHttpServer())
          .post("/me/notificacoes/dispositivos/verificar")
          .set("Authorization", authHeader("fan-1"))
          .send(device)
          .expect(200)
      ).body.subscribed,
    ).toBe(true);
    expect(
      (
        await request(app.getHttpServer())
          .post("/me/notificacoes/dispositivos/verificar")
          .set("Authorization", authHeader("fan-2"))
          .send(device)
          .expect(200)
      ).body.subscribed,
    ).toBe(false);
    const created = await request(app.getHttpServer())
      .post("/admin/notificacoes")
      .set("Authorization", authHeader("admin"))
      .send(campaign)
      .expect(201);
    await finishDispatch();
    expect(mockSendPush).toHaveBeenCalled();
    expect(
      await db.inboxNotification.count({
        where: { campaignId: created.body.id },
      }),
    ).toBe(1);
    await request(app.getHttpServer())
      .post("/internal/jobs/tick")
      .set("Authorization", `Bearer ${jobSecret}`)
      .expect(200);
    await request(app.getHttpServer())
      .get("/internal/jobs/tick")
      .set("Authorization", `Bearer ${jobSecret}`)
      .expect(200);
    const fan = await request(app.getHttpServer())
      .get("/me/notificacoes")
      .set("Authorization", authHeader("fan-1"))
      .expect(200);
    expect(fan.body.items).toHaveLength(3);
    expect(fan.body.unread).toBe(3);
    expect(mockSendMail).toHaveBeenCalled();
    expect(mockSendPush).toHaveBeenCalled();
    const item = fan.body.items.find((n: any) => n.title === campaign.title);
    expect(item.icon).toBe("caravana");
    expect(
      mockSendPush.mock.calls.some(
        (args: unknown[]) => JSON.parse(args[1] as string).icon === "caravana",
      ),
    ).toBe(true);
    await request(app.getHttpServer())
      .patch(`/me/notificacoes/${item.id}/leitura`)
      .set("Authorization", authHeader("fan-2"))
      .send({ lida: true })
      .expect(404);
    await request(app.getHttpServer())
      .patch(`/me/notificacoes/${item.id}/leitura`)
      .set("Authorization", authHeader("fan-1"))
      .send({ lida: true })
      .expect(200);
    expect(
      (
        await request(app.getHttpServer())
          .get("/me/notificacoes")
          .set("Authorization", authHeader("fan-1"))
          .expect(200)
      ).body.unread,
    ).toBe(2);
    expect(
      (
        await request(app.getHttpServer())
          .get("/me/notificacoes")
          .set("Authorization", authHeader("fan-2"))
          .expect(200)
      ).body.items,
    ).toHaveLength(0);
    expect(
      await db.inboxNotification.count({
        where: { autoKey: { startsWith: "vencimento:" } },
      }),
    ).toBe(1);
    expect(
      await db.inboxNotification.count({
        where: { autoKey: { startsWith: "ingresso:" } },
      }),
    ).toBe(1);
    expect(
      await db.inboxNotification.count({
        where: { campaignId: created.body.id },
      }),
    ).toBe(1);
    expect(
      (
        await request(app.getHttpServer())
          .get("/admin/notificacoes")
          .set("Authorization", authHeader("admin"))
          .expect(200)
      ).body.items[0].deliveries.length,
    ).toBeGreaterThan(0);
  });
  it("permite editar, programar e cancelar rascunhos sem dispará-los", async () => {
    const created = await request(app.getHttpServer())
      .post("/admin/notificacoes")
      .set("Authorization", authHeader("admin"))
      .send({ ...campaign, publicar: false })
      .expect(201);
    const { publicar, ...draft } = campaign;
    await request(app.getHttpServer())
      .put(`/admin/notificacoes/${created.body.id}`)
      .set("Authorization", authHeader("admin"))
      .send({ ...draft, title: "Novo título" })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/admin/notificacoes/${created.body.id}/programar`)
      .set("Authorization", authHeader("admin"))
      .send({ scheduledAt: new Date(Date.now() + 86400000).toISOString() })
      .expect(200);
    expect(mockBackground).toHaveLength(0);
    await request(app.getHttpServer())
      .post(`/admin/notificacoes/${created.body.id}/cancelar`)
      .set("Authorization", authHeader("admin"))
      .send({})
      .expect(200);
    await request(app.getHttpServer())
      .get("/internal/jobs/tick")
      .set("Authorization", `Bearer ${jobSecret}`)
      .expect(200);
    expect(
      await db.inboxNotification.count({
        where: { campaignId: created.body.id },
      }),
    ).toBe(0);
  });
  it("exige segredo separado para e-mail transacional e não expõe seu conteúdo", async () => {
    const body = {
      to: "pessoa@example.test",
      subject: "Verificação",
      body: "Token temporário de teste",
    };
    await request(app.getHttpServer())
      .post("/internal/auth/email")
      .send(body)
      .expect(401);
    await request(app.getHttpServer())
      .post("/internal/auth/email")
      .set("Authorization", `Bearer ${jobSecret}`)
      .send(body)
      .expect(401);
    await request(app.getHttpServer())
      .post("/internal/auth/email")
      .set(
        "Authorization",
        `Bearer ${process.env.NOTIFICATIONS_AUTH_EMAIL_SECRET}`,
      )
      .send(body)
      .expect(200);
    expect(mockSendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: body.to,
        subject: body.subject,
        text: body.body,
      }),
    );
  });
  it("gera avisos individuais aos 10 e 5 dias sem repetir ao reprocessar", async () => {
    const dateAfter = (days: number) => {
      const value = new Date(`${date}T12:00:00Z`);
      value.setUTCDate(value.getUTCDate() + days);
      return value.toISOString().slice(0, 10);
    };
    extraDues.push(
      {
        associationId: "assoc-10",
        userId: "fan-1",
        plan: "Brava",
        due: dateAfter(10),
      },
      {
        associationId: "assoc-5",
        userId: "fan-1",
        plan: "Brava",
        due: dateAfter(5),
      },
    );
    const worker = app.get(WorkerService);
    await worker.automaticDue();
    await worker.automaticDue();
    expect(
      await db.inboxNotification.count({
        where: { autoKey: { startsWith: "vencimento:assoc-10:" } },
      }),
    ).toBe(1);
    expect(
      await db.inboxNotification.count({
        where: { autoKey: { startsWith: "vencimento:assoc-5:" } },
      }),
    ).toBe(1);
    const rows = await db.inboxNotification.findMany({
      where: {
        autoKey: {
          in: [
            `vencimento:assoc-10:${dateAfter(10)}:10`,
            `vencimento:assoc-5:${dateAfter(5)}:5`,
          ],
        },
      },
      select: { title: true },
    });
    expect(rows.map((row) => row.title)).toEqual(
      expect.arrayContaining([
        "Seu plano vence em 10 dias",
        "Seu plano vence em 5 dias",
      ]),
    );
  });

  it("vincula a inscrição à conta e envia apenas ao aparelho escolhido", async () => {
    const previous = process.env;
    const appId = "382827da-07cd-4251-b0f0-73481edb48d9";
    process.env = {
      ...previous,
      PUSH_PROVIDER: "onesignal",
      ONESIGNAL_APP_ID: appId,
      ONESIGNAL_API_KEY: "fixture",
      FAN_APP_URL: "https://dev-areasocio.bravailha.com.br",
    };
    const device = { subscriptionId: "546c7fc4-f2b6-465a-84a7-eaf1ed9f738d" };
    const payload = {
      ...device,
      token: "fixture-push-token",
      oneSignalId: "722df068-c9a0-40fd-a2c7-14a6a18273ef",
      items: [
        "atividades",
        "ingressos",
        "associacao",
        "campanhas",
        "marketing",
      ].map((category) => ({
        category,
        app: true,
        email: false,
        push: category === "marketing",
      })),
    };
    const original = global.fetch;
    const sent: string[][] = [];
    const spy = jest
      .spyOn(global, "fetch")
      .mockImplementation(async (url, init) => {
        if (!String(url).startsWith("https://api.onesignal.com/"))
          return original(String(url), init);
        if (init?.method === "GET")
          return Response.json({
            subscriptions: [
              {
                id: device.subscriptionId,
                type: "ChromePush",
                enabled: true,
                token: payload.token,
                app_id: appId,
              },
            ],
          });
        sent.push(JSON.parse(String(init?.body)).include_subscription_ids);
        return Response.json({ id: "aceita" });
      });
    try {
      const post = (suffix: string, body: object, id = "fan-1") =>
        request(app.getHttpServer())
          .post("/me/notificacoes/onesignal" + suffix)
          .set("Authorization", authHeader(id))
          .send(body);
      await post("", payload).expect(200);
      await post("", payload).expect(200);
      await post("", payload, "fan-2").expect(409);
      await post("/remover", device, "fan-2").expect(200);
      expect((await post("/verificar", device)).body.subscribed).toBe(true);
      await request(app.getHttpServer())
        .post("/admin/notificacoes")
        .set("Authorization", authHeader("admin"))
        .send({
          ...campaign,
          channels: { push: true, app: false, email: false },
        })
        .expect(201);
      await finishDispatch();
      expect(sent).toEqual([[device.subscriptionId]]);
      await post("/remover", device).expect(200);
      expect((await post("/verificar", device)).body.subscribed).toBe(false);
    } finally {
      spy.mockRestore();
      process.env = previous;
    }
  });

  it("mantém avisos gerais e bloqueia campanhas sem escolha explícita de marketing", async () => {
    const api = request(app.getHttpServer());
    const id = "fan-2";
    await db.preference.deleteMany({
      where: { userId: id, category: "marketing" },
    });
    const items = ["atividades", "ingressos", "associacao", "campanhas"].map(
      (category) => ({ category, app: true, email: false, push: false }),
    );
    await api
      .post("/me/notificacoes/preferencias")
      .set("Authorization", authHeader(id))
      .send({ items })
      .expect(200);
    for (const category of ["campanha", "aviso"]) {
      const title = "Privacidade " + category;
      await api
        .post("/admin/notificacoes")
        .set("Authorization", authHeader("admin"))
        .send({
          ...campaign,
          category,
          title,
          audience: { type: "nao_socios" },
          channels: { app: true, email: false, push: false },
        })
        .expect(201);
      await finishDispatch();
      const inbox = await api
        .get("/me/notificacoes")
        .set("Authorization", authHeader(id))
        .expect(200);
      expect(
        inbox.body.items.some(
          (item: { title: string }) => item.title === title,
        ),
      ).toBe(category === "aviso");
    }
  });

  it("vincula o destino publicado da campanha e da caravana automática", async () => {
    const api = request(app.getHttpServer());
    const url = "/admin/notificacoes";
    const auth = authHeader("admin");
    const payload = {
      ...campaign,
      category: "evento",
      targetId: activityId,
      channels: { app: true, push: false, email: false },
    };
    await api
      .get(url + "/destinos?destination=eventos")
      .set("Authorization", authHeader("fan-1"))
      .expect(403);
    await api
      .post(url)
      .set("Authorization", auth)
      .send({ ...payload, targetId: jogoId })
      .expect(400);
    await api
      .post(url)
      .set("Authorization", auth)
      .send({ ...payload, destination: "parceiros" })
      .expect(400);
    const saved = await api
      .post(url)
      .set("Authorization", auth)
      .send(payload)
      .expect(201);
    const worker = app.get(WorkerService);
    await finishDispatch();
    published = true;
    publicationTime = new Date().toISOString();
    await api
      .post("/internal/jobs/imediato")
      .set("x-notifications-key", secret)
      .send({ tipo: "caravana", id: activityId, publicadoEm: publicationTime })
      .expect(202);
    await finishDispatch();
    expect(
      await db.inboxNotification.count({
        where: { category: "caravana", targetId: activityId },
      }),
    ).toBe(1);
    await worker.automaticActivities();
    published = false;
    await worker.processCampaign();
    expect(
      await db.inboxNotification.count({
        where: { category: "caravana", targetId: activityId },
      }),
    ).toBe(1);
    const inbox = await api
      .get("/me/notificacoes")
      .set("Authorization", authHeader("fan-1"))
      .expect(200);
    expect(inbox.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          destination: "eventos",
          targetId: activityId,
        }),
        expect.objectContaining({
          destination: "caravanas",
          targetId: activityId,
          title: "O Sport joga, a barra encosta",
          message: "Caravana para Salvador disponível. Garanta sua vaga.",
        }),
      ]),
    );
    expect(
      (await api.get(url + "/" + saved.body.id).set("Authorization", auth)).body
        .targetId,
    ).toBe(activityId);
  });

  it("avisa cadastrados em eventos abertos e respeita os planos nos exclusivos, sem duplicar", async () => {
    const worker = app.get(WorkerService);
    const plano = "c3b8319f-9c57-4ea7-a4ed-94545f243807";
    const api = request(app.getHttpServer());
    for (const [planosPermitidos, esperados] of [
      [[], ["fan-1", "fan-2"]],
      [[jogoId, plano], ["fan-1"]],
      [[jogoId], []],
    ] as [string[], string[]][]) {
      const id = require("node:crypto").randomUUID() as string;
      const publicadoEm = new Date().toISOString();
      evento = { id, nome: "Festa", publicadoEm, planosPermitidos };
      try {
        await api
          .post("/internal/jobs/imediato")
          .set("x-notifications-key", secret)
          .send({ tipo: "evento", id, publicadoEm })
          .expect(202);
        await finishDispatch();
        await worker.automaticActivities();
        await worker.processCampaign();
        const rows = await db.inboxNotification.findMany({
          where: { category: "evento", targetId: id },
          select: { recipientId: true },
          orderBy: { recipientId: "asc" },
        });
        expect(rows.map((row) => row.recipientId)).toEqual(esperados);
      } finally {
        evento = null;
      }
    }
  });

  it("avisa a rodada uma vez por etapa e cada acerto apenas ao seu titular", async () => {
    const worker = app.get(WorkerService);
    for (const phase of ["abertura", "ultimo-dia"]) {
      etapa = phase;
      await worker.automaticPool();
      await worker.automaticPool();
      await worker.processCampaign();
    }
    etapa = "";
    results = [
      { id: jogoId, jogoId, userId: "fan-1", exato: true, pontos: 50 },
      { id: activityId, jogoId, userId: "fan-2", exato: false, pontos: 15 },
    ];
    const state = () =>
      db.jobState.findUniqueOrThrow({ where: { key: "bolao:resultados" } });
    const before = await state();
    const validResults = results;
    results = [{ invalido: true }];
    await expect(worker.automaticPoolResults()).rejects.toThrow();
    expect((await state()).value).toBe(before.value);
    results = validResults;
    await request(app.getHttpServer())
      .post("/internal/jobs/imediato")
      .set("x-notifications-key", secret)
      .send({ tipo: "resultado-bolao", id: jogoId })
      .expect(202);
    await finishDispatch();
    expect((await state()).value).toBe(before.value);
    expect(
      await db.inboxNotification.count({
        where: { autoKey: { startsWith: "bolao:resultado:" } },
      }),
    ).toBe(2);
    await worker.automaticPoolResults();
    await worker.automaticPoolResults();
    expect(Date.parse((await state()).value)).toBeGreaterThanOrEqual(
      Date.parse(before.value),
    );
    const rows = await db.inboxNotification.findMany({
      where: { category: "bolao", targetId: jogoId },
    });
    expect(rows).toHaveLength(4); // Dois avisos gerais e dois resultados.
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          recipientId: "fan-1",
          title: "Bolão aberto!",
        }),
        expect.objectContaining({
          recipientId: "fan-1",
          title: "Última chance!",
        }),
        expect.objectContaining({
          recipientId: "fan-1",
          title: "Na mosca!",
          message: expect.stringContaining("50 pontos"),
        }),
        expect.objectContaining({
          recipientId: "fan-2",
          title: "Você acertou o resultado!",
          message: expect.stringContaining("15 pontos"),
        }),
      ]),
    );
  });
  it("confirma a fila do PDF e evita duplicar o aviso ao reprocessar", async () => {
    const worker = app.get(WorkerService);
    matchTickets = [
      {
        id: jogoId,
        authUserId: "fan-1",
        oferta: { confronto: "Sport × Náutico" },
      },
    ];
    await worker.automaticMatchTickets();
    await worker.automaticMatchTickets();
    const rows = await db.inboxNotification.findMany({
      where: { autoKey: "ingresso-jogo:" + jogoId },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      recipientId: "fan-1",
      targetId: jogoId,
      destination: "ingressos",
      title: "Seu ingresso chegou!",
      message: "Sport × Náutico — Sigam a banda, 90 minutos de alento!",
    });
    expect(recibos).toBe(2);
    matchTickets = [];
  });
  it("restringe o disparo à Core e rejeita destinatário ou mensagem fornecidos", async () => {
    const post = () =>
      request(app.getHttpServer()).post("/internal/jobs/imediato");
    const input = { tipo: "ingresso-jogo", id: jogoId };
    await post()
      .set("Authorization", "Bearer " + jobSecret)
      .send(input)
      .expect(401);
    await post()
      .set("x-notifications-key", secret)
      .send({ ...input, authUserId: "fan-2" })
      .expect(400);
    await post()
      .set("x-notifications-key", secret)
      .send({ ...input, message: "teste" })
      .expect(400);
    await post()
      .set("x-notifications-key", secret)
      .send({ tipo: "campanha", id: jogoId })
      .expect(400);
    expect(mockBackground).toHaveLength(0);
  });
  it("prioriza o ingresso, concorre com o agendador e recupera falha sem duplicar o push", async () => {
    const worker = app.get(WorkerService);
    await db.preference.update({
      where: { userId_category: { userId: "fan-1", category: "ingressos" } },
      data: { app: true, push: true },
    });
    const id = "c83d6095-ceec-448d-a4ed-4f3872af4568";
    const other = "dab7a5af-7d92-495e-a38b-d90755e2b70a";
    matchTickets = [other, id].map((key) => ({
      id: key,
      authUserId: "fan-1",
      oferta: { confronto: "Sport × Náutico" },
    }));
    const post = () =>
      request(app.getHttpServer())
        .post("/internal/jobs/imediato")
        .set("x-notifications-key", secret)
        .send({ tipo: "ingresso-jogo", id })
        .expect(202);
    const where = {
      notification: { autoKey: "ingresso-jogo:" + id },
      channel: "push",
    };
    const delivery = () => db.delivery.findFirstOrThrow({ where });
    mockSendPush.mockClear().mockRejectedValueOnce(new Error("rede"));
    failReceipt = true;
    try {
      await Promise.all([post(), post()]);
      await finishDispatch();
    } finally {
      failReceipt = false;
    }
    expect(
      await db.inboxNotification.count({
        where: { autoKey: "ingresso-jogo:" + other },
      }),
    ).toBe(0);
    expect(await delivery()).toMatchObject({ status: "pendente", attempts: 1 });
    expect(mockSendPush).toHaveBeenCalledTimes(1);
    await db.delivery.updateMany({
      where,
      data: { nextAttemptAt: new Date(0) },
    });
    matchTickets = matchTickets.slice(1);
    await Promise.all([
      post(),
      worker.automaticMatchTickets(),
      worker.processDelivery(),
    ]);
    await finishDispatch();
    expect(await db.delivery.count({ where })).toBe(1);
    expect(await delivery()).toMatchObject({ status: "enviada", attempts: 2 });
    expect(mockSendPush).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mockSendPush.mock.calls[1][1])).toMatchObject({
      destination: "/app/ingressos?id=" + id,
      title: "Seu ingresso chegou!",
    });
    matchTickets = [];
    const api = request(app.getHttpServer());
    const path = "/admin/notificacoes/operacao";
    const row = await delivery();
    const retry = () =>
      api.post("/admin/notificacoes/entregas/" + row.id + "/repetir");
    await api.get(path).set("Authorization", authHeader("fan-1")).expect(403);
    await api.get(path).set("Authorization", authHeader("admin")).expect(403);
    await retry().set("Authorization", authHeader("admin")).expect(403);
    await db.jobState.create({
      data: { key: "fila:falha:teste-monitor", value: "atividades" },
    });
    await retry().set("Authorization", authHeader("master")).expect(409);
    await db.delivery.update({
      where: { id: row.id },
      data: { status: "falhou", attempts: 5, sentAt: null },
    });
    const status = (
      await api.get(path).set("Authorization", authHeader("master")).expect(200)
    ).body;
    expect(status.lastRun).toBeTruthy();
    expect(status.history).toContainEqual(
      expect.objectContaining({ stages: ["atividades"] }),
    );
    expect(status.items).toContainEqual(
      expect.objectContaining({ id: row.id, attempts: 5 }),
    );
    expect(JSON.stringify(status)).not.toMatch(
      /recipientId|targetId|endpoint|lastError/,
    );
    await retry().set("Authorization", authHeader("fan-1")).expect(403);
    const results = await Promise.all(
      [1, 2].map(() => retry().set("Authorization", authHeader("master"))),
    );
    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
    await finishDispatch();
    expect(await delivery()).toMatchObject({ status: "enviada", attempts: 1 });
    expect(mockSendPush).toHaveBeenCalledTimes(3);
  });
});
