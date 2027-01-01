import { z } from "zod";
import { ConflictException, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { waitUntil } from "@vercel/functions";
import { randomUUID } from "node:crypto";
import * as nodemailer from "nodemailer";
import * as webpush from "web-push";
import { checkOneSignalAccess, pushConfig, sendOneSignal } from "./onesignal";
import { Db } from "./db";
import {
  activityMessage,
  matchTicketMessage,
  poolMessage,
  poolResultMessage,
  renewalMessage,
  ticketMessage,
} from "./automatic-messages";
import {
  audienceSchema,
  categoryGroup,
  channelsSchema,
  routeFor,
} from "./contracts";

type Recipient = {
  id: string;
  email: string | null;
  nome: string | null;
  setor: string | null;
};
type Membership = {
  userId: string;
  active: boolean;
  planId: string | null;
  bloqueado?: boolean;
};
type Page<T> = { items: T[]; nextCursor: string | null };
type Immediate =
  | { tipo: "campanha" | "ingresso-jogo" | "resultado-bolao"; id: string }
  | { tipo: "evento" | "caravana"; id: string; publicadoEm: string };
type Activity = {
  id: string;
  nome: string;
  destino?: string;
  planosPermitidos?: string[];
  publicadoEm: string;
};

function dueDelivery(now: Date): Prisma.DeliveryWhereInput {
  return {
    OR: [
      { status: "pendente", nextAttemptAt: { lte: now } },
      { status: "processando", leaseUntil: { lt: now } },
    ],
  };
}
const roundSchema = z.object({
  rodada: z
    .object({
      jogoId: z.uuid(),
      etapa: z.enum(["abertura", "ultimo-dia"]),
      confronto: z.string(),
    })
    .nullable(),
  eligibleIds: z.array(z.string()),
});
const resultsSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      jogoId: z.uuid(),
      userId: z.string().min(1),
      pontos: z.number().int().positive(),
      exato: z.boolean(),
    }),
  ),
  nextCursor: z.uuid().nullable(),
});
type Context =
  | { kind: "pool"; key: string }
  | { kind: "due"; associationId: string; due: string }
  | { kind: "ticket"; ticketId: string; date: string };
const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const plusDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

@Injectable()
export class WorkerService {
  private readonly logger = new Logger(WorkerService.name);
  constructor(private readonly db: Db) {}
  dispatch(input: Immediate) {
    waitUntil(
      this.immediate(input).catch(() => {
        this.logger.warn(
          `Disparo imediato de ${input.tipo} pendente. A fila fará nova tentativa.`,
        );
      }),
    );
  }

  // O envio rápido e o agendador disputam a mesma reserva de entrega.
  // Limite o trabalho desta invocação. O restante continua persistido.
  private async immediate(input: Immediate) {
    const deadline = Date.now() + 20000;
    if (input.tipo === "ingresso-jogo") {
      return this.automaticMatchTickets(input.id);
    }
    if (input.tipo === "resultado-bolao") {
      await this.automaticPoolResults(input.id);
      return this.sendPendingPush(
        {
          category: "bolao",
          targetId: input.id,
          autoKey: { startsWith: "bolao:resultado:" },
        },
        deadline,
      );
    }
    let campaignId = input.id;
    if ("publicadoEm" in input) {
      const params = new URLSearchParams({
        type: input.tipo,
        id: input.id,
        since: input.publicadoEm,
        until: input.publicadoEm,
      });
      const data = await this.brava<Page<Activity>>(
        "/internal/notificacoes/atividades?" + params,
      );
      const activity = data?.items.find(
        (item) =>
          item.id === input.id && item.publicadoEm === input.publicadoEm,
      );
      if (!activity) return;
      campaignId = await this.activityCampaign(input.tipo, activity);
    }
    do {
      const processed = await this.processCampaign([], campaignId);
      await this.sendPendingPush({ campaignId }, deadline);
      if (!processed) break;
    } while (Date.now() < deadline);
  }

  private async sendPendingPush(
    notification: Prisma.InboxNotificationWhereInput,
    deadline: number,
  ) {
    do {
      const batch = await this.db.delivery.findMany({
        where: { notification, channel: "push", ...dueDelivery(new Date()) },
        select: { id: true },
        orderBy: { id: "asc" },
        take: 5,
      });
      await Promise.all(
        batch.map((row) => this.processDelivery(undefined, row.id)),
      );
      if (batch.length < 5) break;
    } while (Date.now() < deadline);
  }
  private async internal<T>(
    base: string,
    path: string,
    body?: unknown,
    missingOk = false,
  ): Promise<T | null> {
    const res = await fetch(`${base.replace(/\/$/, "")}${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        "x-notifications-key": process.env.NOTIFICATIONS_INTERNAL_SECRET!,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (missingOk && res.status === 404) return null;
    if (!res.ok)
      throw new Error(`Serviço interno indisponível (${res.status}).`);
    return (await res.json()) as T;
  }
  private auth<T>(path: string, missingOk = false) {
    return this.internal<T>(
      process.env.AUTH_API_URL!,
      path,
      undefined,
      missingOk,
    );
  }
  private brava<T>(path: string, body?: unknown) {
    return this.internal<T>(process.env.BRAVA_API_URL!, path, body);
  }

  private async createIndividual(data: {
    recipientId: string;
    title: string;
    message: string;
    category: keyof typeof categoryGroup;
    icon?: string;
    destination: string;
    targetId?: string | null;
    channels: { app: boolean; email: boolean; push: boolean };
    campaignId?: string;
    autoKey?: string;
    context?: Context;
  }) {
    const group = categoryGroup[data.category];
    const preference = await this.db.preference.findUnique({
      where: { userId_category: { userId: data.recipientId, category: group } },
    });
    const visible =
      data.channels.app && (preference?.app ?? group !== "marketing");
    const email = data.channels.email && (preference?.email ?? false);
    const push = data.channels.push && (preference?.push ?? false);
    if (!visible && !email && !push) return;
    const config = pushConfig();
    const subscriptions = !push
      ? []
      : config?.provider === "onesignal"
      ? await this.db.oneSignalSubscription.findMany({
          where: { userId: data.recipientId, appId: config.appId },
          select: { id: true },
        })
      : (process.env.PUSH_PROVIDER || "webpush") !== "webpush"
      ? []
      : await this.db.pushSubscription.findMany({
          where: { userId: data.recipientId },
          select: { id: true },
        });
    await this.db.$transaction(async (tx) => {
      const create = {
        recipientId: data.recipientId,
        title: data.title,
        message: data.message,
        category: data.category,
        icon: data.icon ?? "brava",
        destination: data.destination,
        targetId: data.targetId,
        visible,
        campaignId: data.campaignId,
        autoKey: data.autoKey,
        context: data.context as Prisma.InputJsonValue | undefined,
      };
      let row;
      if (data.autoKey)
        row = await tx.inboxNotification.upsert({
          where: { autoKey: data.autoKey },
          create,
          update: { autoKey: data.autoKey },
        });
      else if (data.campaignId)
        row = await tx.inboxNotification.upsert({
          where: {
            campaignId_recipientId: {
              campaignId: data.campaignId,
              recipientId: data.recipientId,
            },
          },
          create,
          update: {},
        });
      else throw new Error("Chave de idempotência obrigatória.");
      const deliveries = [
        ...(email
          ? [{ notificationId: row.id, channel: "email", targetId: "" }]
          : []),
        ...subscriptions.map((sub) => ({
          notificationId: row.id,
          channel: "push",
          targetId: config?.provider === "onesignal" ? "os:" + sub.id : sub.id,
        })),
      ];
      if (deliveries.length)
        await tx.delivery.createMany({
          data: deliveries,
          skipDuplicates: true,
        });
    });
  }
  async processCampaign(failures?: string[], campaignId?: string) {
    const now = new Date();
    const row = await this.db.campaign.findFirst({
      where: {
        id: campaignId,
        OR: [
          { status: "agendada", scheduledAt: { lte: now } },
          { status: "processando", leaseUntil: { lt: now } },
        ],
      },
      orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    });
    if (!row) return false;
    const leaseId = randomUUID();
    const claimed = await this.db.campaign.updateMany({
      where: {
        id: row.id,
        OR: [
          { status: "agendada", scheduledAt: { lte: now } },
          { status: "processando", leaseUntil: { lt: now } },
        ],
      },
      data: {
        status: "processando",
        leaseId,
        leaseUntil: new Date(Date.now() + 120000),
        error: null,
      },
    });
    if (!claimed.count) return false;
    try {
      const eventoAutomatico =
        row.category === "evento" && row.autoKey?.startsWith("evento:");
      const restricao = eventoAutomatico
        ? z
            .object({
              type: z.literal("socios"),
              planosPermitidos: z.array(z.string().min(1)).nonempty(),
            })
            .strict()
            .safeParse(row.audience)
        : null;
      const planos = restricao?.success
        ? restricao.data.planosPermitidos
        : null;
      const audience = audienceSchema.parse(
        planos ? { type: "socios" } : row.audience,
      );
      const channels = channelsSchema.parse(row.channels);
      const users = await this.auth<Page<Recipient>>(
        `/internal/notificacoes/destinatarios${
          row.cursor ? `?cursor=${encodeURIComponent(row.cursor)}` : ""
        }`,
      );
      if (!users) throw new Error("Fonte de destinatários indisponível.");
      const ids = users.items.map((u) => u.id);
      const pool = row.category === "bolao" ? await this.poolRound(ids) : null;
      if (pool && pool.key !== row.autoKey) {
        await this.db.campaign.updateMany({
          where: { id: row.id, leaseId },
          data: { status: "cancelada", leaseId: null, leaseUntil: null },
        });
        return true;
      }
      const memberships =
        !pool && ids.length
          ? await this.brava<{ items: Membership[] }>(
              "/internal/notificacoes/associacoes",
              { ids },
            )
          : { items: [] };
      if (!memberships) throw new Error("Fonte de associações indisponível.");
      const byId = new Map(memberships.items.map((m) => [m.userId, m]));
      for (const user of users.items) {
        const member = byId.get(user.id);
        if (eventoAutomatico && member?.bloqueado) continue;
        if (
          planos &&
          (!member?.active || !member.planId || !planos.includes(member.planId))
        )
          continue;
        const matches = pool
          ? pool.eligibleIds.includes(user.id)
          : audience.type === "todos" ||
            (audience.type === "nao_socios" && !member?.active) ||
            (audience.type === "socios" && !!member?.active) ||
            (audience.type === "plano" &&
              !!member?.active &&
              member.planId === audience.planId) ||
            (audience.type === "setor" && user.setor === audience.setor);
        if (matches)
          await this.createIndividual({
            recipientId: user.id,
            campaignId: row.id,
            title: row.title,
            message: row.message,
            category: row.category as keyof typeof categoryGroup,
            icon: row.icon,
            destination: row.destination,
            targetId: row.targetId,
            context: pool?.key ? { kind: "pool", key: pool.key } : undefined,
            channels,
          });
      }
      await this.db.campaign.updateMany({
        where: { id: row.id, leaseId },
        data: users.nextCursor
          ? {
              cursor: users.nextCursor,
              status: "agendada",
              leaseId: null,
              leaseUntil: null,
            }
          : {
              status: "processada",
              sentAt: new Date(),
              cursor: null,
              leaseId: null,
              leaseUntil: null,
            },
      });
      return true;
    } catch {
      failures?.push("campanhas");
      await this.db.campaign.updateMany({
        where: { id: row.id, leaseId },
        data: {
          status: "agendada",
          scheduledAt: new Date(Date.now() + 60000),
          leaseId: null,
          leaseUntil: null,
          error: "Falha ao processar público; nova tentativa programada.",
        },
      });
      return false;
    }
  }
  async automaticDue() {
    const date = today();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const data: Page<{
        associationId: string;
        userId: string;
        plan: string;
        due: string;
      }> | null = await this.brava(
        `/internal/notificacoes/vencimentos?date=${date}${
          cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
        }`,
      );
      if (!data) throw new Error("Vencimentos indisponíveis.");
      for (const item of data.items) {
        const user = await this.auth<Recipient>(
          `/internal/notificacoes/destinatarios/${encodeURIComponent(
            item.userId,
          )}`,
          true,
        );
        if (!user || !item.due) continue;
        const days =
          item.due === date ? 0 : item.due === plusDays(date, 5) ? 5 : 10;
        const when = item.due.split("-").reverse().join("/");
        await this.createIndividual({
          recipientId: item.userId,
          autoKey: `vencimento:${item.associationId}:${item.due}:${days}`,
          ...renewalMessage(item.plan, when, days),
          category: "cobranca",
          destination: "pagamentos",
          channels: { app: true, email: true, push: true },
          context: {
            kind: "due",
            associationId: item.associationId,
            due: item.due,
          },
        });
      }
      cursor = data.nextCursor;
      pages++;
    } while (cursor && pages < 1000);
    if (cursor)
      throw new Error("Limite de processamento de vencimentos excedido.");
  }
  async automaticMatchTickets(ticketId?: string) {
    // A Core mantém o aviso pendente até a caixa de entrada e as entregas serem persistidas.
    const data = await this.brava<{
      items: {
        id: string;
        authUserId: string;
        oferta: { confronto: string };
      }[];
    }>(
      "/internal/notificacoes/ingressos-jogos" +
        (ticketId ? "?id=" + encodeURIComponent(ticketId) : ""),
    );
    if (!data) throw new Error("Ingressos de jogos indisponíveis.");
    const ids: string[] = [];
    for (const item of data.items) {
      if (ticketId && item.id !== ticketId) continue;
      await this.createIndividual({
        recipientId: item.authUserId,
        autoKey: "ingresso-jogo:" + item.id,
        ...matchTicketMessage(item.oferta.confronto),
        category: "ingresso",
        destination: "ingressos",
        targetId: item.id,
        channels: { app: true, email: false, push: true },
      });
      ids.push(item.id);
    }
    // A confirmação da Core e o envio usam o registro já persistido.
    // Uma falha em uma das chamadas não deve interromper a outra.
    const operations = await Promise.allSettled([
      ...(ids.length
        ? [
            this.brava("/internal/notificacoes/ingressos-jogos/confirmar", {
              ids,
            }),
          ]
        : []),
      ...(ticketId
        ? [
            this.sendPendingPush(
              { autoKey: "ingresso-jogo:" + ticketId },
              Date.now() + 20000,
            ),
          ]
        : []),
    ]);
    if (operations.some((result) => result.status === "rejected"))
      throw new Error("Processamento do ingresso pendente.");
  }

  async automaticTickets() {
    const date = today();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const data: Page<{
        id: string;
        userId: string;
        nome: string;
        tipo: string;
      }> | null = await this.brava(
        `/internal/notificacoes/ingressos?date=${date}${
          cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
        }`,
      );
      if (!data) throw new Error("Ingressos indisponíveis.");
      for (const item of data.items) {
        if (
          !(await this.auth<Recipient>(
            `/internal/notificacoes/destinatarios/${encodeURIComponent(
              item.userId,
            )}`,
            true,
          ))
        )
          continue;
        await this.createIndividual({
          recipientId: item.userId,
          autoKey: `ingresso:${item.id}:${date}`,
          ...ticketMessage(item.tipo, item.nome),
          category: "ingresso",
          destination: "ingressos",
          channels: { app: true, email: true, push: true },
          context: { kind: "ticket", ticketId: item.id, date },
        });
      }
      cursor = data.nextCursor;
      pages++;
    } while (cursor && pages < 1000);
    if (cursor)
      throw new Error("Limite de processamento de ingressos excedido.");
  }
  private async activityCampaign(type: "evento" | "caravana", item: Activity) {
    const autoKey = `${type}:${item.id}:${item.publicadoEm}`;
    const row = await this.db.campaign.upsert({
      where: { autoKey },
      create: {
        autoKey,
        ...activityMessage(type, item),
        category: type,
        targetId: item.id,
        destination: type === "evento" ? "eventos" : "caravanas",
        // A ausência do campo em versões antigas da Core nunca amplia o público.
        audience:
          type === "evento" && Array.isArray(item.planosPermitidos)
            ? item.planosPermitidos.length
              ? { type: "socios", planosPermitidos: item.planosPermitidos }
              : { type: "todos" }
            : { type: "socios" },
        channels: { app: true, email: true, push: true },
        actorId: "sistema",
        status: "agendada",
        scheduledAt: new Date(),
      },
      update: { autoKey },
      select: { id: true },
    });
    return row.id;
  }

  async automaticActivities() {
    const state = await this.db.jobState.findUnique({
      where: { key: "atividades:watermark" },
    });
    if (!state) {
      await this.db.jobState.upsert({
        where: { key: "atividades:watermark" },
        create: {
          key: "atividades:watermark",
          value: new Date().toISOString(),
        },
        update: {},
      });
      return;
    }
    const until = new Date();
    const since = new Date(
      new Date(state.value).getTime() - 1000,
    ).toISOString();
    for (const type of ["evento", "caravana"] as const) {
      let cursor: string | null = null;
      let pages = 0;
      do {
        const data: Page<Activity> | null = await this.brava(
          `/internal/notificacoes/atividades?type=${type}&since=${encodeURIComponent(
            since,
          )}&until=${encodeURIComponent(until.toISOString())}${
            cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
          }`,
        );
        if (!data) throw new Error("Atividades indisponíveis.");
        for (const item of data.items) {
          if (new Date(item.publicadoEm) > until) continue;
          await this.activityCampaign(type, item);
        }
        cursor = data.nextCursor;
        pages++;
      } while (cursor && pages < 1000);
      if (cursor) throw new Error("Limite de atividades excedido.");
    }
    await this.db.jobState.update({
      where: { key: "atividades:watermark" },
      data: { value: until.toISOString() },
    });
  }
  private async poolRound(ids: string[]) {
    const data = roundSchema.parse(
      await this.brava("/internal/notificacoes/bolao", { ids }),
    );
    const { rodada } = data;
    return {
      ...data,
      key: rodada ? "bolao:" + rodada.etapa + ":" + rodada.jogoId : null,
    };
  }

  async automaticPool() {
    const { rodada, key } = await this.poolRound([]);
    if (!rodada || !key) return;
    const last = rodada.etapa === "ultimo-dia";
    await this.db.campaign.upsert({
      where: { autoKey: key },
      update: {},
      create: {
        autoKey: key,
        actorId: "sistema",
        status: "agendada",
        scheduledAt: new Date(),
        ...poolMessage(rodada.confronto, last),
        category: "bolao",
        destination: "bolao",
        targetId: rodada.jogoId,
        audience: { type: "socios" },
        channels: { app: true, push: true, email: false },
      },
    });
  }

  async automaticPoolResults(jogoId?: string) {
    const key = "bolao:resultados";
    const state = await this.db.jobState.findUniqueOrThrow({ where: { key } });
    const until = new Date().toISOString();
    const since = state.value;
    // Releia o último minuto no próximo ciclo sem recuar para antes da implantação.
    const next = new Date(
      Math.max(Date.parse(since), Date.parse(until) - 60000),
    ).toISOString();
    const params = new URLSearchParams({ since, until });
    if (jogoId) params.set("jogoId", jogoId);
    for (let page = 0; page < 1000; page++) {
      const result = resultsSchema.parse(
        await this.brava("/internal/notificacoes/bolao/resultados?" + params),
      );
      for (const item of result.items) {
        if (jogoId && item.jogoId !== jogoId) continue;
        const autoKey = "bolao:resultado:" + item.id;
        if (
          await this.db.inboxNotification.findUnique({
            where: { autoKey },
            select: { id: true },
          })
        )
          continue;
        const user = await this.auth<Recipient>(
          "/internal/notificacoes/destinatarios/" +
            encodeURIComponent(item.userId),
          true,
        );
        if (!user) continue;
        await this.createIndividual({
          recipientId: item.userId,
          autoKey,
          category: "bolao",
          destination: "bolao",
          targetId: item.jogoId,
          ...poolResultMessage(item.exato, item.pontos),
          channels: { app: true, push: true, email: false },
        });
      }
      if (!result.nextCursor) {
        // Apenas a varredura completa pode avançar o marcador compartilhado.
        if (jogoId) return;
        await this.db.jobState.updateMany({
          where: { key, value: since },
          data: { value: next },
        });
        return;
      }
      params.set("cursor", result.nextCursor);
    }
    throw new Error("Limite de resultados do bolão excedido.");
  }

  private async isStillRelevant(
    context: Prisma.JsonValue | null,
    userId: string,
  ) {
    if (!context || typeof context !== "object" || Array.isArray(context))
      return true;
    if (context.kind === "pool" && typeof context.key === "string") {
      const pool = await this.poolRound([userId]);
      return pool.key === context.key && pool.eligibleIds.includes(userId);
    }
    if (
      context.kind === "due" &&
      typeof context.associationId === "string" &&
      typeof context.due === "string"
    ) {
      const current = await this.brava<{
        active: boolean;
        userId: string;
        due: string | null;
      }>(
        `/internal/notificacoes/associacao/${encodeURIComponent(
          context.associationId,
        )}`,
      );
      return (
        !!current &&
        current.active &&
        current.userId === userId &&
        current.due === context.due
      );
    }
    if (
      context.kind === "ticket" &&
      typeof context.ticketId === "string" &&
      typeof context.date === "string"
    ) {
      const current = await this.brava<{ valid: boolean; userId: string }>(
        `/internal/notificacoes/ingresso/${encodeURIComponent(
          context.ticketId,
        )}?date=${encodeURIComponent(context.date)}`,
      );
      return (
        !!current &&
        current.valid &&
        current.userId === userId &&
        context.date === today()
      );
    }
    return false;
  }
  async processDelivery(failures?: string[], deliveryId?: string) {
    const now = new Date();
    const row = await this.db.delivery.findFirst({
      where: { id: deliveryId, ...dueDelivery(now) },
      orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
      include: { notification: true },
    });
    if (!row) return false;
    const leaseId = randomUUID();
    const claimed = await this.db.delivery.updateMany({
      where: { id: row.id, ...dueDelivery(now) },
      data: {
        status: "processando",
        leaseId,
        leaseUntil: new Date(Date.now() + 60000),
        attempts: { increment: 1 },
      },
    });
    if (!claimed.count) return false;
    try {
      const notification = row.notification;
      const user = await this.auth<Recipient>(
        `/internal/notificacoes/destinatarios/${encodeURIComponent(
          notification.recipientId,
        )}`,
        true,
      );
      const group =
        categoryGroup[notification.category as keyof typeof categoryGroup];
      const pref = group
        ? await this.db.preference.findUnique({
            where: {
              userId_category: {
                userId: notification.recipientId,
                category: group,
              },
            },
          })
        : null;
      if (
        !user ||
        notification.canceledAt ||
        !group ||
        !pref?.[row.channel as "push" | "email"] ||
        !(await this.isStillRelevant(
          notification.context,
          notification.recipientId,
        ))
      ) {
        await this.db.delivery.updateMany({
          where: { id: row.id, leaseId },
          data: { status: "cancelada", leaseId: null, leaseUntil: null },
        });
        return true;
      }
      const config = pushConfig();
      if (
        (row.channel === "email" &&
          (!process.env.SMTP_HOST ||
            !process.env.SMTP_FROM ||
            !process.env.FAN_APP_URL)) ||
        (row.channel === "push" && !config)
      ) {
        await this.db.delivery.updateMany({
          where: { id: row.id, leaseId },
          data: {
            status: "pendente",
            attempts: row.attempts,
            nextAttemptAt: new Date(Date.now() + 900000),
            lastError: "Canal não configurado.",
            leaseId: null,
            leaseUntil: null,
          },
        });
        return true;
      }
      if (row.channel === "email") {
        if (!user.email) {
          await this.db.delivery.updateMany({
            where: { id: row.id, leaseId },
            data: {
              status: "cancelada",
              lastError: "Destinatário sem e-mail.",
              leaseId: null,
              leaseUntil: null,
            },
          });
          return true;
        }
        if (!process.env.SMTP_HOST || !process.env.SMTP_FROM)
          throw new Error("E-mail não configurado.");
        const port = Number(process.env.SMTP_PORT || 587);
        const transport = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port,
          secure: port === 465,
          requireTLS: port !== 465,
          ...(process.env.SMTP_USER
            ? {
                auth: {
                  user: process.env.SMTP_USER,
                  pass: process.env.SMTP_PASSWORD,
                },
              }
            : {}),
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 15000,
        });
        const appUrl = (process.env.FAN_APP_URL || "").replace(/\/$/, "");
        await transport.sendMail({
          from: process.env.SMTP_FROM,
          to: user.email,
          subject: notification.title,
          text: `${notification.message}\n\n${appUrl}${routeFor(
            notification.destination,
            notification.targetId,
          )}`,
        });
      } else if (row.channel === "push" && config?.provider === "onesignal") {
        const sub =
          row.targetId.startsWith("os:") &&
          (await this.db.oneSignalSubscription.findFirst({
            where: {
              id: row.targetId.slice(3),
              userId: user.id,
              appId: config.appId,
            },
          }));
        if (
          !sub ||
          !(await sendOneSignal(
            config,
            sub.subscriptionId,
            row.id,
            notification,
          ))
        ) {
          if (sub)
            await this.db.oneSignalSubscription.deleteMany({
              where: { id: sub.id, userId: user.id },
            });
          await this.db.delivery.updateMany({
            where: { id: row.id, leaseId },
            data: {
              status: "cancelada",
              lastError: "Dispositivo indisponível.",
              leaseId: null,
              leaseUntil: null,
            },
          });
          return true;
        }
      } else if (row.channel === "push") {
        const sub = await this.db.pushSubscription.findUnique({
          where: { id: row.targetId },
        });
        if (!sub || sub.userId !== user.id) {
          await this.db.delivery.updateMany({
            where: { id: row.id, leaseId },
            data: { status: "cancelada", leaseId: null, leaseUntil: null },
          });
          return true;
        }
        if (
          !process.env.VAPID_PUBLIC_KEY ||
          !process.env.VAPID_PRIVATE_KEY ||
          !process.env.VAPID_SUBJECT
        )
          throw new Error("Push não configurado.");
        webpush.setVapidDetails(
          process.env.VAPID_SUBJECT,
          process.env.VAPID_PUBLIC_KEY,
          process.env.VAPID_PRIVATE_KEY,
        );
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            JSON.stringify({
              title: notification.title,
              message: notification.message,
              icon: notification.icon,
              destination: routeFor(
                notification.destination,
                notification.targetId,
              ),
              id: notification.id,
            }),
            { TTL: 3600, timeout: 15000 },
          );
        } catch (err) {
          if (
            [404, 410].includes(
              (err as { statusCode?: number }).statusCode ?? 0,
            )
          ) {
            await this.db.pushSubscription.deleteMany({
              where: { id: sub.id, userId: user.id },
            });
            await this.db.delivery.updateMany({
              where: { id: row.id, leaseId },
              data: {
                status: "cancelada",
                lastError: "Dispositivo indisponível.",
                leaseId: null,
                leaseUntil: null,
              },
            });
            return true;
          }
          throw err;
        }
      } else throw new Error("Canal desconhecido.");
      await this.db.delivery.updateMany({
        where: { id: row.id, leaseId },
        data: {
          status: "enviada",
          sentAt: new Date(),
          lastError: null,
          leaseId: null,
          leaseUntil: null,
        },
      });
      return true;
    } catch {
      const attempts = row.attempts + 1;
      if (attempts >= 5 && !failures?.includes("entregas"))
        failures?.push("entregas");
      await this.db.delivery.updateMany({
        where: { id: row.id, leaseId },
        data: {
          status: attempts >= 5 ? "falhou" : "pendente",
          nextAttemptAt: new Date(
            Date.now() + Math.min(3600000, 60000 * 2 ** attempts),
          ),
          lastError:
            "Não foi possível entregar; verifique o canal e sua configuração.",
          leaseId: null,
          leaseUntil: null,
        },
      });
      return true;
    }
  }
  private async checkDatabase(now: Date) {
    // Leituras sequenciais evitam abrir várias conexões no primeiro acesso à função.
    const issues: { source: string; code: string }[] = [];
    async function read<T>(source: string, query: () => Promise<T>) {
      try {
        return await query();
      } catch (error) {
        const code =
          error instanceof Prisma.PrismaClientKnownRequestError
            ? error.code
            : error instanceof Prisma.PrismaClientInitializationError
            ? error.errorCode
            : undefined;
        issues.push({
          source,
          code: code && /^P\d{4}$/.test(code) ? code : "unknown",
        });
        return undefined;
      }
    }
    const state = await read("JobState", () =>
      this.db.jobState.findUnique({
        where: { key: "atividades:watermark" },
        select: { value: true },
      }),
    );
    const since = state ? Date.parse(state.value) : NaN;
    if (state !== undefined && !Number.isFinite(since)) {
      issues.push({
        source: "JobState",
        code: state ? "invalid_marker" : "missing_marker",
      });
    }
    const campaigns = await read("Campaign", () =>
      this.db.campaign.count({
        where: {
          OR: [
            { status: "agendada", scheduledAt: { lte: now } },
            { status: "processando", leaseUntil: { lt: now } },
          ],
        },
      }),
    );
    const deliveries = await read("Delivery", () =>
      this.db.delivery.count({
        where: {
          OR: [
            { status: "pendente", nextAttemptAt: { lte: now } },
            { status: "processando", leaseUntil: { lt: now } },
          ],
        },
      }),
    );
    await read("OneSignalSubscription", () =>
      this.db.oneSignalSubscription.findFirst({ select: { id: true } }),
    );
    return { issues, since, campaigns, deliveries };
  }

  // Não chama tick, não avança o marcador de atividades e não cria registros.
  async check() {
    const now = new Date();
    const date = today();
    const [auth, core, onesignal, database, reminders, bolao] =
      await Promise.all([
        this.auth<Page<Recipient>>("/internal/notificacoes/destinatarios")
          .then((result) => Array.isArray(result?.items))
          .catch(() => false),
        this.brava<{ items: Membership[] }>(
          "/internal/notificacoes/associacoes",
          { ids: [] },
        )
          .then((result) => Array.isArray(result?.items))
          .catch(() => false),
        checkOneSignalAccess().catch(() => false),
        this.checkDatabase(now),
        Promise.all(
          ["vencimentos", "ingressos", "ingressos-jogos"].map(
            async (source) => {
              const data = await this.brava<Page<unknown>>(
                "/internal/notificacoes/" + source + "?date=" + date,
              );
              if (!Array.isArray(data?.items))
                throw new Error("Lembretes indisponíveis.");
              return data.items.length > 0;
            },
          ),
        ).catch(() => null),
        Promise.all([
          this.poolRound([]),
          this.db.jobState.findUniqueOrThrow({
            where: { key: "bolao:resultados" },
          }),
          this.brava(
            "/internal/notificacoes/bolao/resultados?" +
              new URLSearchParams({
                since: now.toISOString(),
                until: now.toISOString(),
              }),
          ),
        ])
          .then(
            ([, state, result]) =>
              Number.isFinite(Date.parse(state.value)) &&
              resultsSchema.safeParse(result).success,
          )
          .catch(() => false),
      ]);
    const { since, issues, campaigns, deliveries } = database;
    const activities =
      core && Number.isFinite(since)
        ? await Promise.all(
            ["evento", "caravana"].map(async (type) => {
              const query = new URLSearchParams({
                type,
                since: new Date(since - 1000).toISOString(),
                until: now.toISOString(),
              });
              const data = await this.brava<Page<unknown>>(
                "/internal/notificacoes/atividades?" + query,
              );
              if (!Array.isArray(data?.items))
                throw new Error("Atividades indisponíveis.");
              return data.items.length > 0;
            }),
          ).catch(() => null)
        : null;
    return {
      checks: {
        auth,
        core,
        onesignal,
        bolao,
        database: !issues.length,
        activities: Boolean(activities),
        reminders: Boolean(reminders),
      },
      ...(issues.length && { databaseIssues: issues }),
      campaigns: campaigns ?? null,
      deliveries: deliveries ?? null,
      hasPublications: activities?.some(Boolean) ?? null,
      hasReminders: reminders?.some(Boolean) ?? null,
    };
  }

  private readonly failedFilter: Prisma.DeliveryWhereInput = {
    status: "falhou",
    sentAt: null,
    notification: { canceledAt: null },
  };

  async operation(page: number) {
    const failed = this.failedFilter;
    const perPage = 10;
    const desde = new Date(Date.now() - 30 * 86400000);
    const [state, total, items, pending, history, waitingChannel] =
      await this.db.$transaction([
        this.db.jobState.findUnique({ where: { key: "fila:ultimo-ciclo" } }),
        this.db.delivery.count({ where: failed }),
        this.db.delivery.findMany({
          where: failed,
          orderBy: [{ nextAttemptAt: "desc" }, { id: "asc" }],
          take: perPage,
          skip: (page - 1) * perPage,
          select: {
            id: true,
            channel: true,
            attempts: true,
            notification: { select: { category: true, createdAt: true } },
          },
        }),
        this.db.delivery.count({
          where: {
            notification: failed.notification,
            status: { in: ["pendente", "processando"] },
          },
        }),
        this.db.jobState.findMany({
          where: {
            key: { startsWith: "fila:falha:" },
            updatedAt: { gte: desde },
          },
          orderBy: { updatedAt: "desc" },
          take: 20,
          select: { updatedAt: true, value: true },
        }),
        this.db.delivery.count({
          where: {
            notification: failed.notification,
            status: "pendente",
            lastError: "Canal não configurado.",
          },
        }),
      ]);
    return {
      page,
      perPage,
      total,
      pending,
      waitingChannel,
      history: history.map((h) => ({
        at: h.updatedAt,
        stages: h.value.split(",").filter(Boolean),
      })),
      items,
      lastRun: state?.updatedAt ?? null,
      failures: state ? state.value.split(",").filter(Boolean) : [],
      delayed: state
        ? Date.now() - state.updatedAt.getTime() > 15 * 60000
        : null,
    };
  }

  async retryFailed(id: string, actor: { id: string }) {
    await this.db.$transaction(async (tx) => {
      const result = await tx.delivery.updateMany({
        where: { id, ...this.failedFilter },
        data: {
          status: "pendente",
          attempts: 0,
          leaseId: null,
          leaseUntil: null,
          lastError: null,
          nextAttemptAt: new Date(),
        },
      });
      if (!result.count)
        throw new ConflictException(
          "Entrega indisponível para nova tentativa. Atualize a lista.",
        );
      await tx.jobState.create({
        data: { key: "reenvio:" + id + ":" + randomUUID(), value: actor.id },
      });
    });
    // Reutiliza a entrega original, inclusive a chave de idempotência e a validação de preferências.
    waitUntil(
      this.processDelivery(undefined, id).catch(() =>
        this.logger.warn("Reenvio pendente para o próximo ciclo."),
      ),
    );
    return { queued: true };
  }

  async tick() {
    const failures: string[] = [];
    for (const [name, fn] of [
      ["atividades", () => this.automaticActivities()],
      ["vencimentos", () => this.automaticDue()],
      ["ingressos", () => this.automaticTickets()],
      ["ingressos-jogos", () => this.automaticMatchTickets()],
      ["bolao", () => this.automaticPool()],
      ["resultados-bolao", () => this.automaticPoolResults()],
    ] as const) {
      try {
        await fn();
      } catch {
        failures.push(name);
        this.logger.warn(`Falha ao processar ${name}.`);
      }
    }
    let campaigns = 0;
    let deliveries = 0;
    for (let i = 0; i < 10; i++) {
      if (!(await this.processCampaign(failures))) break;
      campaigns++;
    }
    for (let i = 0; i < 50; i++) {
      if (!(await this.processDelivery(failures))) break;
      deliveries++;
    }
    const key = "fila:ultimo-ciclo";
    const value = failures.join(",");
    await this.db.jobState.upsert({
      where: { key },
      create: { key, value },
      update: { value, updatedAt: new Date() },
    });
    if (failures.length) {
      try {
        await this.db.jobState.create({
          data: { key: "fila:falha:" + randomUUID(), value },
        });
        await this.db.jobState.deleteMany({
          where: {
            key: { startsWith: "fila:falha:" },
            updatedAt: { lt: new Date(Date.now() - 30 * 86400000) },
          },
        });
      } catch {
        this.logger.warn("Não foi possível registrar o histórico da fila.");
      }
    }
    return { campaigns, deliveries, failures };
  }
}
