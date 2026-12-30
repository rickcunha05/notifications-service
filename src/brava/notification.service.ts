import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { Db } from "./db";
import { z } from "zod";
import {
  categories,
  groups,
  type CampaignInput,
  type subscriptionSchema,
  type oneSignalRegistration,
} from "./contracts";
import { pushConfig, verifyDevice } from "./onesignal";

@Injectable()
export class NotificationService {
  constructor(private readonly db: Db) {}
  async inbox(userId: string, page: number) {
    const where = { recipientId: userId, visible: true, canceledAt: null };
    const [items, total, unread] = await this.db.$transaction([
      this.db.inboxNotification.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * 20,
        take: 20,
        select: {
          id: true,
          title: true,
          message: true,
          category: true,
          icon: true,
          destination: true,
          targetId: true,
          readAt: true,
          createdAt: true,
        },
      }),
      this.db.inboxNotification.count({ where }),
      this.db.inboxNotification.count({ where: { ...where, readAt: null } }),
    ]);
    return { items, total, unread, page, perPage: 20 };
  }
  async markRead(userId: string, id: string, read: boolean) {
    const result = await this.db.inboxNotification.updateMany({
      where: { id, recipientId: userId, visible: true, canceledAt: null },
      data: { readAt: read ? new Date() : null },
    });
    if (!result.count)
      throw new NotFoundException("Notificação não encontrada.");
    return { ok: true };
  }
  async preferences(userId: string) {
    const saved = await this.db.preference.findMany({
      where: { userId },
      select: { category: true, app: true, push: true, email: true },
    });
    return {
      items: groups.map(
        (category) =>
          saved.find((p) => p.category === category) ?? {
            category,
            app: category !== "marketing",
            push: false,
            email: false,
          },
      ),
    };
  }
  private preferenceWrites(
    userId: string,
    items: NonNullable<z.infer<typeof subscriptionSchema>["items"]>,
    tx: Prisma.TransactionClient = this.db,
  ) {
    return items.map((item) =>
      tx.preference.upsert({
        where: { userId_category: { userId, category: item.category } },
        create: { userId, ...item },
        update: { app: item.app, push: item.push, email: item.email },
      }),
    );
  }
  async savePreferences(
    userId: string,
    items: NonNullable<z.infer<typeof subscriptionSchema>["items"]>,
  ) {
    await this.db.$transaction(this.preferenceWrites(userId, items));
    return this.preferences(userId);
  }
  async registerOneSignal(
    userId: string,
    input: z.infer<typeof oneSignalRegistration>,
  ) {
    const config = pushConfig();
    if (config?.provider !== "onesignal")
      throw new ServiceUnavailableException("OneSignal indisponível.");
    await verifyDevice(config, input);
    const where = {
      appId: config.appId,
      subscriptionId: input.subscriptionId,
      userId,
    };
    await this.db.$transaction(async (tx) => {
      await tx.oneSignalSubscription.createMany({
        data: [where],
        skipDuplicates: true,
      });
      if (
        !(await tx.oneSignalSubscription.findFirst({
          where,
          select: { id: true },
        }))
      ) {
        throw new ConflictException("Dispositivo vinculado a outra conta.");
      }
      await Promise.all(this.preferenceWrites(userId, input.items, tx));
    });
    return { ok: true };
  }

  async checkOneSignal(userId: string, subscriptionId: string) {
    const config = pushConfig();
    const found =
      config?.provider === "onesignal" &&
      (await this.db.oneSignalSubscription.findFirst({
        where: { userId, subscriptionId, appId: config.appId },
        select: { id: true },
      }));
    return { subscribed: Boolean(found) };
  }

  async removeOneSignal(userId: string, subscriptionId: string) {
    await this.db.oneSignalSubscription.deleteMany({
      where: { userId, subscriptionId },
    });
    return { ok: true };
  }

  private validateEndpoint(value: string) {
    const url = new URL(value);
    const hosts = (
      process.env.PUSH_ALLOWED_HOSTS ||
      "fcm.googleapis.com,updates.push.services.mozilla.com,push.apple.com,notify.windows.com"
    )
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !hosts.some(
        (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
      )
    )
      throw new BadRequestException("Serviço de push não permitido.");
    return url.toString();
  }
  async subscribe(userId: string, data: z.infer<typeof subscriptionSchema>) {
    const endpoint = this.validateEndpoint(data.endpoint);
    if (pushConfig()?.provider !== "webpush")
      throw new ServiceUnavailableException(
        "Push indisponível neste ambiente.",
      );
    await this.db.$transaction(async (tx) => {
      // O navegador deve gerar outra assinatura ao trocar de conta.
      await tx.pushSubscription.createMany({
        data: [{ userId, endpoint, ...data.keys }],
        skipDuplicates: true,
      });
      const result = await tx.pushSubscription.updateMany({
        where: { endpoint, userId },
        data: data.keys,
      });
      if (!result.count)
        throw new ConflictException(
          "Gere uma nova inscrição neste dispositivo.",
        );
      if (data.items)
        await Promise.all(this.preferenceWrites(userId, data.items, tx));
    });
    return { ok: true };
  }
  async ownsSubscription(userId: string, endpoint: string) {
    const normalized = this.validateEndpoint(endpoint);
    return {
      subscribed: Boolean(
        await this.db.pushSubscription.findFirst({
          where: { userId, endpoint: normalized },
          select: { id: true },
        }),
      ),
    };
  }
  async unsubscribe(userId: string, endpoint: string) {
    await this.db.pushSubscription.deleteMany({
      where: { userId, endpoint: this.validateEndpoint(endpoint) },
    });
    return { ok: true };
  }
  async destinations(destination: "eventos" | "caravanas", id?: string) {
    const params = new URLSearchParams({
      type: destination === "eventos" ? "evento" : "caravana",
    });
    if (id) params.set("id", id);
    try {
      const base = process.env.BRAVA_API_URL!.replace(/\/$/, "");
      const response = await fetch(
        base + "/internal/notificacoes/destinos?" + params,
        {
          headers: {
            "x-notifications-key": process.env.NOTIFICATIONS_INTERNAL_SECRET!,
          },
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!response.ok) throw new Error();
      return z
        .object({
          items: z.array(
            z.object({
              id: z.uuid(),
              nome: z.string(),
              data: z.string(),
              hora: z.string(),
            }),
          ),
        })
        .parse(await response.json());
    } catch {
      throw new ServiceUnavailableException(
        "Não foi possível consultar as atividades publicadas.",
      );
    }
  }

  private async checkTarget({
    destination,
    targetId,
  }: {
    destination: string;
    targetId?: string | null;
  }) {
    if (!targetId) return;
    if (destination !== "eventos" && destination !== "caravanas")
      throw new BadRequestException(
        "Selecione Eventos ou Caravanas para vincular uma atividade.",
      );
    const { items } = await this.destinations(destination, targetId);
    if (!items.some((item) => item.id === targetId))
      throw new BadRequestException(
        "A atividade selecionada não está publicada. Escolha outro destino.",
      );
  }

  async campaigns(page: number) {
    const [items, total] = await this.db.$transaction([
      this.db.campaign.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * 20,
        take: 20,
        select: {
          id: true,
          title: true,
          category: true,
          destination: true,
          targetId: true,
          audience: true,
          channels: true,
          status: true,
          scheduledAt: true,
          createdAt: true,
          sentAt: true,
          error: true,
          _count: { select: { notifications: true } },
        },
      }),
      this.db.campaign.count(),
    ]);
    const counts = await Promise.all(
      items.map((item) =>
        this.db.delivery.groupBy({
          by: ["channel", "status"],
          where: { notification: { campaignId: item.id } },
          _count: { _all: true },
        }),
      ),
    );
    return {
      items: items.map((item, index) => ({
        ...item,
        deliveries: counts[index].map((c) => ({
          channel: c.channel,
          status: c.status,
          count: c._count._all,
        })),
      })),
      total,
      page,
      perPage: 20,
    };
  }
  async campaign(id: string) {
    const row = await this.db.campaign.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        message: true,
        category: true,
        icon: true,
        destination: true,
        targetId: true,
        audience: true,
        channels: true,
        scheduledAt: true,
        status: true,
      },
    });
    if (!row) throw new NotFoundException("Campanha não encontrada.");
    return row;
  }
  async createCampaign(
    actorId: string,
    input: CampaignInput,
    publish: boolean,
  ) {
    if (
      publish &&
      input.scheduledAt &&
      new Date(input.scheduledAt).getTime() < Date.now() - 60_000
    )
      throw new BadRequestException("Escolha um horário futuro.");
    await this.checkTarget(input);
    const row = await this.db.campaign.create({
      data: {
        ...input,
        audience: input.audience as Prisma.InputJsonValue,
        channels: input.channels as Prisma.InputJsonValue,
        scheduledAt: publish
          ? input.scheduledAt
            ? new Date(input.scheduledAt)
            : new Date()
          : input.scheduledAt
          ? new Date(input.scheduledAt)
          : null,
        actorId,
        status: publish ? "agendada" : "rascunho",
      },
    });
    return { id: row.id, status: row.status, scheduledAt: row.scheduledAt };
  }
  async schedule(id: string, when: string | null) {
    if (when && new Date(when).getTime() < Date.now() - 60_000)
      throw new BadRequestException("Escolha um horário futuro.");
    const draft = await this.db.campaign.findFirst({
      where: { id, status: "rascunho" },
      select: { targetId: true, destination: true, updatedAt: true },
    });
    if (!draft)
      throw new ConflictException("Somente rascunhos podem ser agendados.");
    await this.checkTarget(draft);
    const result = await this.db.campaign.updateMany({
      where: { id, status: "rascunho", updatedAt: draft.updatedAt },
      data: {
        status: "agendada",
        scheduledAt: when ? new Date(when) : new Date(),
      },
    });
    if (!result.count)
      throw new ConflictException("Somente rascunhos podem ser programados.");
    return { ok: true };
  }
  async updateDraft(id: string, input: CampaignInput) {
    await this.checkTarget(input);
    const data = {
      ...input,
      targetId: input.targetId ?? null,
      audience: input.audience as Prisma.InputJsonValue,
      channels: input.channels as Prisma.InputJsonValue,
      scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
    };
    const result = await this.db.campaign.updateMany({
      where: { id, status: "rascunho" },
      data,
    });
    if (!result.count)
      throw new ConflictException("Somente rascunhos podem ser alterados.");
    return { ok: true };
  }
  async cancel(id: string) {
    const result = await this.db.campaign.updateMany({
      where: { id, status: { in: ["rascunho", "agendada"] } },
      data: { status: "cancelada" },
    });
    if (!result.count)
      throw new ConflictException("Não é possível cancelar esta campanha.");
    return { ok: true };
  }
  providerStatus() {
    const config = pushConfig();
    return {
      app: true,
      email: Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM),
      push: Boolean(config),
      pushProvider: config?.provider ?? null,
      oneSignalAppId: config?.provider === "onesignal" ? config.appId : null,
      vapidPublicKey: config?.provider === "webpush" ? config.key : null,
      categories,
    };
  }
}
