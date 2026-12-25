import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Db } from './db';
import { categories, groups, type CampaignInput } from './contracts';

@Injectable()
export class NotificationService {
  constructor(private readonly db: Db) {}
  async inbox(userId: string, page: number) {
    const where = { recipientId: userId, visible: true, canceledAt: null };
    const [items, total, unread] = await this.db.$transaction([
      this.db.inboxNotification.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * 20, take: 20, select: { id: true, title: true, message: true, category: true, icon: true, destination: true, readAt: true, createdAt: true } }),
      this.db.inboxNotification.count({ where }), this.db.inboxNotification.count({ where: { ...where, readAt: null } }),
    ]);
    return { items, total, unread, page, perPage: 20 };
  }
  async markRead(userId: string, id: string, read: boolean) {
    const result = await this.db.inboxNotification.updateMany({ where: { id, recipientId: userId, visible: true, canceledAt: null }, data: { readAt: read ? new Date() : null } });
    if (!result.count) throw new NotFoundException('Notificação não encontrada.');
    return { ok: true };
  }
  async preferences(userId: string) {
    const saved = await this.db.preference.findMany({ where: { userId } });
    return { items: groups.map(category => saved.find(p => p.category === category) ?? { category, app: true, push: false, email: false }) };
  }
  async savePreferences(userId: string, items: { category: string; app: boolean; push: boolean; email: boolean }[]) {
    await this.db.$transaction(items.map(item => this.db.preference.upsert({ where: { userId_category: { userId, category: item.category } }, create: { userId, ...item }, update: { app: item.app, push: item.push, email: item.email } })));
    return this.preferences(userId);
  }
  private validateEndpoint(value: string) {
    const url = new URL(value);
    const hosts = (process.env.PUSH_ALLOWED_HOSTS || 'fcm.googleapis.com,updates.push.services.mozilla.com,push.apple.com,notify.windows.com').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) throw new BadRequestException('Serviço de push não permitido.');
    return url.toString();
  }
  async subscribe(userId: string, data: { endpoint: string; keys: { p256dh: string; auth: string } }) {
    const endpoint = this.validateEndpoint(data.endpoint);
    await this.db.pushSubscription.upsert({ where: { endpoint }, create: { userId, endpoint, ...data.keys }, update: { userId, ...data.keys } });
    return { ok: true };
  }
  async ownsSubscription(userId: string, endpoint: string) {
    const normalized = this.validateEndpoint(endpoint);
    return { subscribed: Boolean(await this.db.pushSubscription.findFirst({ where: { userId, endpoint: normalized }, select: { id: true } })) };
  }
  async unsubscribe(userId: string, endpoint: string) {
    await this.db.pushSubscription.deleteMany({ where: { userId, endpoint } });
    return { ok: true };
  }
  async campaigns(page: number) {
    const [items, total] = await this.db.$transaction([
      this.db.campaign.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * 20, take: 20, select: { id: true, title: true, category: true, destination: true, audience: true, channels: true, status: true, scheduledAt: true, createdAt: true, sentAt: true, error: true, _count: { select: { notifications: true } } } }),
      this.db.campaign.count(),
    ]);
    const counts = await Promise.all(items.map(item => this.db.delivery.groupBy({ by: ['channel', 'status'], where: { notification: { campaignId: item.id } }, _count: { _all: true } })));
    return { items: items.map((item, index) => ({ ...item, deliveries: counts[index].map(c => ({ channel: c.channel, status: c.status, count: c._count._all })) })), total, page, perPage: 20 };
  }
  async campaign(id: string) {
    const row = await this.db.campaign.findUnique({ where: { id }, select: { id: true, title: true, message: true, category: true, icon: true, destination: true, audience: true, channels: true, scheduledAt: true, status: true } });
    if (!row) throw new NotFoundException('Campanha não encontrada.');
    return row;
  }
  async createCampaign(actorId: string, input: CampaignInput, publish: boolean) {
    if (publish && input.scheduledAt && new Date(input.scheduledAt).getTime() < Date.now() - 60_000) throw new BadRequestException('Escolha um horário futuro.');
    const row = await this.db.campaign.create({ data: { ...input, audience: input.audience as Prisma.InputJsonValue, channels: input.channels as Prisma.InputJsonValue, scheduledAt: publish ? input.scheduledAt ? new Date(input.scheduledAt) : new Date() : input.scheduledAt ? new Date(input.scheduledAt) : null, actorId, status: publish ? 'agendada' : 'rascunho' } });
    return { id: row.id, status: row.status, scheduledAt: row.scheduledAt };
  }
  async schedule(id: string, when: string | null) {
    if (when && new Date(when).getTime() < Date.now() - 60_000) throw new BadRequestException('Escolha um horário futuro.');
    const result = await this.db.campaign.updateMany({ where: { id, status: 'rascunho' }, data: { status: 'agendada', scheduledAt: when ? new Date(when) : new Date() } });
    if (!result.count) throw new ConflictException('Somente rascunhos podem ser programados.');
    return { ok: true };
  }
  async updateDraft(id: string, input: CampaignInput) {
    const data = { ...input, audience: input.audience as Prisma.InputJsonValue, channels: input.channels as Prisma.InputJsonValue, scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null };
    const result = await this.db.campaign.updateMany({ where: { id, status: 'rascunho' }, data });
    if (!result.count) throw new ConflictException('Somente rascunhos podem ser alterados.');
    return { ok: true };
  }
  async cancel(id: string) {
    const result = await this.db.campaign.updateMany({ where: { id, status: { in: ['rascunho', 'agendada'] } }, data: { status: 'cancelada' } });
    if (!result.count) throw new ConflictException('Não é possível cancelar esta campanha.');
    return { ok: true };
  }
  providerStatus() {
    return { app: true, email: Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM), push: Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT), vapidPublicKey: process.env.VAPID_PUBLIC_KEY || null, categories };
  }
}
