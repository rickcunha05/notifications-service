import { corsOrigins, configureServiceUrls } from "./domains";

const origins = [
  "https://areasocio.bravailha.com.br",
  "https://admin.bravailha.com.br",
  "https://loja.bravailha.com.br",
];
const legacy = "https://legado.vercel.app";
const env = {
  NODE_ENV: "production",
  CORS_ORIGINS: [
    legacy,
    "https://dev-admin.bravailha.com.br",
    "https://api.bravailha.com.br",
    "http://localhost:5173",
  ].join(","),
};

it("limita produção ao domínio oficial e aos sites Brava", () => {
  expect(corsOrigins(env)).toEqual(["https://bravailha.com.br", ...origins]);
});

it("não mistura as origens da prévia com as de produção", () => {
  expect(corsOrigins({ ...env, VERCEL_ENV: "preview" })).toEqual(
    origins.map((url) => url.replace("https://", "https://dev-")),
  );
});

it("mantém o desenvolvimento local e descarta aliases antigos mesmo quando configurados", () => {
  expect(corsOrigins({})).toContain("http://localhost:5173");
  expect(
    corsOrigins({ CORS_ORIGINS: legacy + ",http://127.0.0.1:5174" }),
  ).not.toContain(legacy);
  expect(corsOrigins({ CORS_ORIGINS: "http://127.0.0.1:5174" })).toContain(
    "http://127.0.0.1:5174",
  );
  expect(() =>
    corsOrigins({ CORS_ORIGINS: "https://*.bravailha.com.br" }),
  ).toThrow("CORS_ORIGINS");
});

it("usa os endereços oficiais da Auth, Core e Área do Sócio em produção", () => {
  const prod: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    AUTH_API_URL: legacy,
  };
  configureServiceUrls(prod);
  expect(prod.AUTH_API_URL).toBe("https://auth.bravailha.com.br");
  expect(prod.BRAVA_API_URL).toBe("https://api.bravailha.com.br");
  expect(prod.FAN_APP_URL).toBe("https://areasocio.bravailha.com.br");
  const preview: NodeJS.ProcessEnv = {
    VERCEL_ENV: "preview",
    NODE_ENV: "production",
  };
  configureServiceUrls(preview);
  expect(preview.AUTH_API_URL).toBeUndefined();
});

it("recusa mistura de serviços oficiais em Preview e Production", () => {
  for (const [key, service] of Object.entries({
    AUTH_API_URL: "auth",
    BRAVA_API_URL: "api",
    FAN_APP_URL: "areasocio",
  })) {
    const url = "https://" + service + ".bravailha.com.br";
    const dev = url.replace("https://", "https://dev-");
    expect(() =>
      configureServiceUrls({ VERCEL_ENV: "preview", [key]: url }),
    ).toThrow(key);
    expect(() =>
      configureServiceUrls({ VERCEL_ENV: "production", [key]: dev }),
    ).toThrow(key);
    expect(() =>
      configureServiceUrls({
        VERCEL_ENV: "preview",
        [key]: "https://other.example.test",
      }),
    ).toThrow(key);
    expect(() =>
      configureServiceUrls({ VERCEL_ENV: "preview", [key]: dev }),
    ).not.toThrow();
  }
});
