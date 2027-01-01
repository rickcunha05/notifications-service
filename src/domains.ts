const sites = ["areasocio", "admin", "loja"];
const production = [
  "https://bravailha.com.br",
  ...sites.map((site) => "https://" + site + ".bravailha.com.br"),
];
const development = sites.map(
  (site) => "https://dev-" + site + ".bravailha.com.br",
);

export function corsOrigins(env: Record<string, unknown>): string[] {
  const configured = String(env.CORS_ORIGINS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const preview = env.VERCEL_ENV === "preview";
  const hosted =
    env.VERCEL_ENV === "production" || env.NODE_ENV === "production";
  const allowed = preview ? development : production;
  const extra = configured.filter((value) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error("CORS_ORIGINS inválido. Use origens HTTP/HTTPS exatas.");
    }
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.origin !== value ||
      value.includes("*")
    ) {
      throw new Error("CORS_ORIGINS inválido. Use origens HTTP/HTTPS exatas.");
    }
    const host = url.hostname.replace(/\.$/, "");
    if (host.endsWith(".vercel.app")) return false;
    if (host === "bravailha.com.br" || host.endsWith(".bravailha.com.br"))
      return allowed.includes(value);
    return !hosted && !preview;
  });
  const local = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
    "http://localhost:5175",
    "http://127.0.0.1:5175",
  ];
  const defaults = hosted || preview || configured.length ? [] : local;
  return [...new Set([...allowed, ...defaults, ...extra])];
}

export function configureServiceUrls(env: NodeJS.ProcessEnv) {
  const preview = env.VERCEL_ENV === "preview";
  if (
    !preview &&
    env.VERCEL_ENV !== "production" &&
    env.NODE_ENV !== "production"
  )
    return;
  const defaults = {
    AUTH_API_URL: "https://auth.bravailha.com.br",
    BRAVA_API_URL: "https://api.bravailha.com.br",
    FAN_APP_URL: "https://areasocio.bravailha.com.br",
  };
  for (const [key, url] of Object.entries(defaults)) {
    if (
      !env[key] ||
      /^https?:\/\/[a-z0-9.-]+\.vercel\.app\/?$/i.test(env[key])
    ) {
      if (!preview) env[key] = url;
      else if (env[key])
        throw new Error(key + " exige o domínio de desenvolvimento.");
      continue;
    }
    if (!URL.canParse(env[key]!)) throw new Error(key + " inválida.");
    const configured = new URL(env[key]!);
    const expected = preview ? url.replace("https://", "https://dev-") : url;
    if (
      configured.protocol !== "https:" ||
      configured.username ||
      configured.password ||
      configured.search ||
      configured.hash ||
      (["preview", "production"].includes(env.VERCEL_ENV ?? "") &&
        (configured.origin !== expected || configured.pathname !== "/")) ||
      ((configured.hostname.replace(/\.$/, "").endsWith(".bravailha.com.br") ||
        configured.hostname === "bravailha.com.br") &&
        configured.origin !== expected)
    )
      throw new Error(key + " incompatível com o ambiente.");
  }
}
