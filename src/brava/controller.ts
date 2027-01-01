import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import * as nodemailer from "nodemailer";
import { z } from "zod";
import { accountMailSchema, renderAccountMail } from "./account-mail";
import { SkipThrottle } from "@nestjs/throttler";
import { NotificationService } from "./notification.service";
import { Db } from "./db";
import { WorkerService } from "./worker.service";
import {
  AdminGuard,
  MonitorGuard,
  AuthMailGuard,
  CoreGuard,
  JobGuard,
  UserGuard,
} from "./security";
import {
  campaignSchema,
  preferenceSchema,
  subscriptionSchema,
  oneSignalDevice,
  oneSignalRegistration,
} from "./contracts";

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new BadRequestException(result.error.issues.map((i) => i.message));
  return result.data;
}
const pageSchema = z.coerce.number().int().min(1).max(100000).default(1);
const idSchema = z.string().uuid();
@ApiTags("Notificações")
@ApiBearerAuth()
@UseGuards(UserGuard)
@Controller()
export class NotificationsController {
  constructor(
    private readonly service: NotificationService,
    private readonly worker: WorkerService,
  ) {}
  @Get("me/notificacoes")
  @ApiOperation({ summary: "Listar minhas notificações e quantidade não lida" })
  inbox(@Req() req: any, @Query("page") page?: string) {
    return this.service.inbox(req.identity.id, parse(pageSchema, page));
  }
  @Patch("me/notificacoes/:id/leitura")
  read(@Req() req: any, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(z.object({ lida: z.boolean() }).strict(), body);
    return this.service.markRead(
      req.identity.id,
      parse(idSchema, id),
      input.lida,
    );
  }
  @Get("me/notificacoes/preferencias")
  preferences(@Req() req: any) {
    return this.service.preferences(req.identity.id);
  }
  @Post("me/notificacoes/preferencias")
  @HttpCode(200)
  savePreferences(@Req() req: any, @Body() body: unknown) {
    return this.service.savePreferences(
      req.identity.id,
      parse(preferenceSchema, body).items,
    );
  }
  @Get("me/notificacoes/canais")
  channels() {
    return this.service.providerStatus();
  }
  @Post("me/notificacoes/onesignal")
  @HttpCode(200)
  activate(@Req() req: any, @Body() body: unknown) {
    return this.service.registerOneSignal(
      req.identity.id,
      parse(oneSignalRegistration, body),
    );
  }
  @Post("me/notificacoes/onesignal/verificar")
  @HttpCode(200)
  check(@Req() req: any, @Body() body: unknown) {
    return this.service.checkOneSignal(
      req.identity.id,
      parse(oneSignalDevice, body).subscriptionId,
    );
  }
  @Post("me/notificacoes/onesignal/remover")
  @HttpCode(200)
  remove(@Req() req: any, @Body() body: unknown) {
    return this.service.removeOneSignal(
      req.identity.id,
      parse(oneSignalDevice, body).subscriptionId,
    );
  }
  @Post("me/notificacoes/dispositivos")
  @HttpCode(200)
  subscribe(@Req() req: any, @Body() body: unknown) {
    return this.service.subscribe(
      req.identity.id,
      parse(subscriptionSchema, body),
    );
  }
  @Post("me/notificacoes/dispositivos/verificar")
  @HttpCode(200)
  ownsSubscription(@Req() req: any, @Body() body: unknown) {
    const input = parse(
      z.object({ endpoint: z.string().url().max(2048) }).strict(),
      body,
    );
    return this.service.ownsSubscription(req.identity.id, input.endpoint);
  }
  @Post("me/notificacoes/dispositivos/remover")
  @HttpCode(200)
  unsubscribe(@Req() req: any, @Body() body: unknown) {
    const input = parse(
      z.object({ endpoint: z.string().url().max(2048) }).strict(),
      body,
    );
    return this.service.unsubscribe(req.identity.id, input.endpoint);
  }
  @Get("admin/notificacoes")
  @UseGuards(AdminGuard)
  campaigns(@Query("page") page?: string) {
    return this.service.campaigns(parse(pageSchema, page));
  }
  @Get("admin/notificacoes/destinos")
  @UseGuards(AdminGuard)
  destinations(@Query("destination") destination: string) {
    return this.service.destinations(
      parse(z.enum(["eventos", "caravanas"]), destination),
    );
  }
  @Get("admin/notificacoes/operacao")
  @UseGuards(MonitorGuard)
  @Header("Cache-Control", "private, no-store")
  operation(@Query("page") page?: string) {
    return this.worker.operation(parse(pageSchema, page));
  }

  @Post("admin/notificacoes/entregas/:id/repetir")
  @UseGuards(MonitorGuard)
  @HttpCode(202)
  retry(@Req() req: any, @Param("id") id: string) {
    return this.worker.retryFailed(parse(idSchema, id), req.identity);
  }

  @Get("admin/notificacoes/:id")
  @UseGuards(AdminGuard)
  campaign(@Param("id") id: string) {
    return this.service.campaign(parse(idSchema, id));
  }
  @Post("admin/notificacoes")
  @UseGuards(AdminGuard)
  async create(@Req() req: any, @Body() body: unknown) {
    const input = parse(
      campaignSchema.extend({ publicar: z.boolean() }).strict(),
      body,
    );
    const { publicar, ...campaign } = input;
    const saved = await this.service.createCampaign(
      req.identity.id,
      campaign,
      publicar,
    );
    if (publicar && !campaign.scheduledAt)
      this.worker.dispatch({ tipo: "campanha", id: saved.id });
    return saved;
  }
  @Put("admin/notificacoes/:id")
  @UseGuards(AdminGuard)
  update(@Param("id") id: string, @Body() body: unknown) {
    return this.service.updateDraft(
      parse(idSchema, id),
      parse(campaignSchema, body),
    );
  }
  @Post("admin/notificacoes/:id/programar")
  @HttpCode(200)
  @UseGuards(AdminGuard)
  async schedule(@Param("id") id: string, @Body() body: unknown) {
    const input = parse(
      z
        .object({
          scheduledAt: z.string().datetime({ offset: true }).nullable(),
        })
        .strict(),
      body,
    );
    const saved = await this.service.schedule(
      parse(idSchema, id),
      input.scheduledAt,
    );
    if (!input.scheduledAt) this.worker.dispatch({ tipo: "campanha", id });
    return saved;
  }
  @Post("admin/notificacoes/:id/cancelar")
  @HttpCode(200)
  @UseGuards(AdminGuard)
  cancel(@Param("id") id: string) {
    return this.service.cancel(parse(idSchema, id));
  }
}
@ApiTags("Operação interna")
@Controller("internal/jobs")
@SkipThrottle()
export class JobsController {
  constructor(private readonly worker: WorkerService) {}
  @Post("imediato")
  @HttpCode(202)
  @UseGuards(CoreGuard)
  immediate(@Body() body: unknown) {
    const input = parse(
      z.union([
        z
          .object({
            tipo: z.enum(["ingresso-jogo", "resultado-bolao"]),
            id: z.uuid(),
          })
          .strict(),
        z
          .object({
            tipo: z.enum(["evento", "caravana"]),
            id: z.uuid(),
            publicadoEm: z.iso.datetime(),
          })
          .strict(),
      ]),
      body,
    );
    this.worker.dispatch(input);
    return { accepted: true };
  }
  @Get("check")
  @UseGuards(JobGuard)
  @ApiOperation({
    summary: "Verificar conexões e pendências sem processar a fila",
  })
  check() {
    return this.worker.check();
  }
  @Post("tick")
  @HttpCode(200)
  @UseGuards(JobGuard)
  @ApiOperation({
    summary: "Processar lote de campanhas e entregas; requer segredo de job",
  })
  tick() {
    return this.worker.tick();
  }
  @Get("tick")
  @UseGuards(JobGuard)
  scheduledTick() {
    return this.worker.tick();
  }
}
@ApiTags("Saúde")
@Controller("health")
@SkipThrottle()
export class HealthController {
  constructor(private readonly db: Db) {}
  @Get("live") live() {
    return { status: "ok" };
  }
  @Get("ready") async ready() {
    await this.db.$queryRaw`SELECT 1`;
    return { status: "ok" };
  }
}
@ApiTags("E-mail transacional interno")
@Controller("internal/auth")
@SkipThrottle()
export class AuthMailController {
  @Post("email")
  @HttpCode(200)
  @UseGuards(AuthMailGuard)
  async send(@Body() body: unknown) {
    const input = parse(
      z.union([
        accountMailSchema,
        z
          .object({
            to: z.string().email().max(254),
            subject: z.string().trim().min(1).max(120),
            body: z.string().min(1).max(5000),
          })
          .strict(),
      ]),
      body,
    );
    if (!process.env.SMTP_HOST || !process.env.SMTP_FROM)
      throw new ServiceUnavailableException("E-mail não configurado.");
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
    try {
      const message =
        "template" in input
          ? renderAccountMail(input)
          : { subject: input.subject, text: input.body };
      await transport.sendMail({
        from: process.env.SMTP_FROM,
        to: input.to,
        ...message,
      });
    } catch {
      throw new ServiceUnavailableException(
        "Não foi possível enviar o e-mail.",
      );
    }
    return { accepted: true };
  }
}
