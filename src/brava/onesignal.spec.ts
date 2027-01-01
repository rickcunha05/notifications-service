import { pushConfig, sendOneSignal, verifyDevice } from "./onesignal";

const config = {
  provider: "onesignal" as const,
  appId: "382827da-07cd-4251-b0f0-73481edb48d9",
  url: "https://dev-areasocio.bravailha.com.br",
};
const device = { oneSignalId: "user", subscriptionId: "sub", token: "token" };
const notice = {
  title: "Aviso",
  message: "Seu ingresso",
  destination: "ingressos",
};
const previous = process.env;
beforeEach(() => {
  process.env = {
    ...previous,
    PUSH_PROVIDER: "onesignal",
    ONESIGNAL_APP_ID: config.appId,
    ONESIGNAL_API_KEY: "fixture",
    FAN_APP_URL: config.url,
  };
});
afterEach(() => {
  jest.restoreAllMocks();
  process.env = previous;
});

test("bloqueia produção em preview e chave ausente", () => {
  expect(pushConfig()).toEqual(config);
  process.env.ONESIGNAL_APP_ID = "b43036fb-0612-47fc-b7e6-4c38885aaec6";
  expect(pushConfig()).toBeNull();
  process.env.FAN_APP_URL = "https://areasocio.bravailha.com.br";
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "preview";
  expect(pushConfig()).toBeNull();
  process.env.VERCEL_ENV = "production";
  expect(pushConfig()?.provider).toBe("onesignal");
  delete process.env.ONESIGNAL_API_KEY;
  expect(pushConfig()).toBeNull();
});

test("rejeita token de dispositivo diferente", async () => {
  jest.spyOn(global, "fetch").mockResolvedValue(
    Response.json({
      subscriptions: [
        {
          id: device.subscriptionId,
          token: "outro",
          type: "ChromePush",
          enabled: true,
        },
      ],
    }),
  );
  await expect(verifyDevice(config, device)).rejects.toThrow("inválida");
});

test("mantém a chave de idempotência no reenvio e nunca usa segmentos", async () => {
  const calls = jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ id: "aceita" }));
  await expect(
    sendOneSignal(config, "sub", "entrega", notice),
  ).rejects.toThrow();
  expect(await sendOneSignal(config, "sub", "entrega", notice)).toBe(true);
  for (const [, init] of calls.mock.calls) {
    const body = JSON.parse(String(init?.body));
    expect(body.include_subscription_ids).toEqual(["sub"]);
    expect(body.included_segments).toBeUndefined();
    expect(body.headings).toEqual({ en: notice.title, pt: notice.title });
    expect(body.contents).toEqual({ en: notice.message, pt: notice.message });
    expect(body.idempotency_key).toBe("entrega");
    expect(body.url).toBe(config.url + "/app/ingressos");
  }
});

test.each([
  ["ingressos", "/app/ingressos?id=" + config.appId],
  ["eventos", "/app/eventos?id=" + config.appId],
  ["caravanas", "/app/caravanas?id=" + config.appId],
  ["bolao", "/app/jogos/" + config.appId + "/ingressos"],
])(
  "inclui o destino específico de %s na URL do push",
  async (destination, path) => {
    const calls = jest
      .spyOn(global, "fetch")
      .mockResolvedValueOnce(Response.json({ id: "enviada" }));
    await sendOneSignal(config, "sub", "entrega", {
      ...notice,
      destination,
      targetId: config.appId,
    });
    expect(JSON.parse(String(calls.mock.calls[0][1]?.body)).url).toBe(
      config.url + path,
    );
  },
);

test("distingue inscrição inválida e resposta sem aceite", async () => {
  jest
    .spyOn(global, "fetch")
    .mockResolvedValueOnce(
      Response.json(
        { errors: { invalid_player_ids: ["sub"] } },
        { status: 400 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ id: "" }));
  expect(await sendOneSignal(config, "sub", "entrega", notice)).toBe(false);
  await expect(
    sendOneSignal(config, "sub", "entrega", notice),
  ).rejects.toThrow();
});
