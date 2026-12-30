import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { z } from "zod";
import { routeFor } from "./contracts";

// onesignal:managed v1
const productionApp = "b43036fb-0612-47fc-b7e6-4c38885aaec6";
const origin = "https://areasocio.bravailha.com.br";

export function pushConfig() {
  const env = process.env;
  if ((env.PUSH_PROVIDER || "webpush") === "webpush") {
    return env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT
      ? { provider: "webpush" as const, key: env.VAPID_PUBLIC_KEY }
      : null;
  }
  const appId = env.ONESIGNAL_APP_ID?.trim();
  const url = env.FAN_APP_URL?.replace(/\/$/, "");
  if (
    env.PUSH_PROVIDER !== "onesignal" ||
    !appId ||
    !z.string().uuid().safeParse(appId).success ||
    !env.ONESIGNAL_API_KEY?.trim() ||
    !url ||
    !/^https:\/\/[^/?#@]+$/.test(url)
  )
    return null;
  if (
    appId === productionApp &&
    (url !== origin ||
      env.NODE_ENV !== "production" ||
      (env.VERCEL_ENV && env.VERCEL_ENV !== "production"))
  )
    return null;
  if (url === origin && appId !== productionApp) return null;
  return { provider: "onesignal" as const, appId, url };
}

type Config = Extract<ReturnType<typeof pushConfig>, { provider: "onesignal" }>;

async function request(path: string, body?: object) {
  return fetch("https://api.onesignal.com/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Key " + process.env.ONESIGNAL_API_KEY!.trim(),
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
}

// Consulta autenticada e sem envio. Não devolve o conteúdo de nenhuma mensagem.
export async function checkOneSignalAccess() {
  const config = pushConfig();
  if (config?.provider !== "onesignal") return false;
  const response = await request(
    "notifications?app_id=" + config.appId + "&limit=1",
  );
  await response.body?.cancel();
  return response.status === 200;
}

// Compara a inscrição do SDK com a que pertence ao app. O token nunca vai para o banco.
export async function verifyDevice(
  config: Config,
  input: {
    subscriptionId: string;
    oneSignalId: string;
    token: string;
  },
) {
  const result = await request(
    `apps/${config.appId}/users/by/onesignal_id/${input.oneSignalId}`,
  ).catch(() => null);
  if (!result?.ok)
    throw new ServiceUnavailableException(
      "Não foi possível verificar o dispositivo.",
    );
  const user = (await result.json()) as {
    subscriptions?: Array<{
      id: string;
      app_id?: string;
      type: string;
      token: string;
      enabled: boolean;
    }>;
  };
  if (
    !user.subscriptions?.some(
      (s) =>
        s.id === input.subscriptionId &&
        s.enabled === true &&
        (!s.app_id || s.app_id === config.appId) &&
        s.token === input.token &&
        /push/i.test(s.type),
    )
  ) {
    throw new BadRequestException("Inscrição de push inválida ou inativa.");
  }
}

export async function sendOneSignal(
  config: Config,
  subscriptionId: string,
  deliveryId: string,
  notification: {
    title: string;
    message: string;
    destination: string;
    targetId?: string | null;
  },
) {
  const result = await request("notifications?c=push", {
    app_id: config.appId,
    include_subscription_ids: [subscriptionId],
    target_channel: "push",
    headings: { en: notification.title, pt: notification.title },
    contents: { en: notification.message, pt: notification.message },
    url: config.url + routeFor(notification.destination, notification.targetId),
    chrome_web_icon: config.url + "/icons/brava-192.png",
    idempotency_key: deliveryId,
    ttl: 3600,
  });
  if (result.ok || result.status === 400) {
    const response = (await result.json()) as {
      id?: string;
      errors?: { invalid_player_ids?: string[] };
    };
    if (response.errors?.invalid_player_ids?.includes(subscriptionId))
      return false;
    if (result.ok && response.id) return true;
  }
  throw new Error("Falha ao enviar push pelo OneSignal.");
}
