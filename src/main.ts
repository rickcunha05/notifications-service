import "./preview-env";
import "./load-local-env";
import { configureServiceUrls, corsOrigins } from "./domains";
import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  NestFastifyApplication,
} from "@nestjs/platform-fastify";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { BravaNotificationsModule } from "./brava/app.module";

// Apenas mensagens de configuração definidas aqui podem ser exibidas nos logs.
class StartupConfigError extends Error {}

async function bootstrap() {
  configureServiceUrls(process.env);
  const app = await NestFactory.create<NestFastifyApplication>(
    BravaNotificationsModule,
    new FastifyAdapter({ bodyLimit: 65536 }),
  );
  const required = [
    "DATABASE_URL",
    "AUTH_API_URL",
    "BRAVA_API_URL",
    "NOTIFICATIONS_INTERNAL_SECRET",
    "NOTIFICATIONS_JOB_SECRET",
  ];
  const missing = required.filter((key) => !process.env[key]?.trim());
  if (missing.length)
    throw new StartupConfigError(
      `Variáveis obrigatórias ausentes: ${missing.join(", ")}.`,
    );
  if (
    (process.env.NOTIFICATIONS_INTERNAL_SECRET?.length ?? 0) < 32 ||
    (process.env.NOTIFICATIONS_JOB_SECRET?.length ?? 0) < 32 ||
    process.env.NOTIFICATIONS_INTERNAL_SECRET ===
      process.env.NOTIFICATIONS_JOB_SECRET
  )
    throw new StartupConfigError(
      "Os segredos de comunicação e job devem ser distintos e ter pelo menos 32 caracteres.",
    );
  const mailSecret = process.env.NOTIFICATIONS_AUTH_EMAIL_SECRET;
  if (
    mailSecret &&
    (mailSecret.length < 32 ||
      mailSecret === process.env.NOTIFICATIONS_INTERNAL_SECRET ||
      mailSecret === process.env.NOTIFICATIONS_JOB_SECRET)
  )
    throw new StartupConfigError(
      "NOTIFICATIONS_AUTH_EMAIL_SECRET deve ser distinto e ter pelo menos 32 caracteres.",
    );
  const db = new URL(process.env.DATABASE_URL!);
  if (!["postgres:", "postgresql:"].includes(db.protocol))
    throw new StartupConfigError("DATABASE_URL deve ser PostgreSQL.");
  for (const key of ["AUTH_API_URL", "BRAVA_API_URL", "FAN_APP_URL"])
    if (process.env[key]) {
      const url = new URL(process.env[key]!);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (process.env.NODE_ENV === "production" && url.protocol !== "https:")
      )
        throw new StartupConfigError(`${key} inválida.`);
    }
  app.enableCors({
    origin: corsOrigins(process.env),
    credentials: true,
    allowedHeaders: ["Content-Type", "Authorization"],
    methods: ["GET", "POST", "PUT", "PATCH", "OPTIONS"],
  });
  app
    .getHttpAdapter()
    .getInstance()
    .addHook("onSend", async (_request, reply, payload) => {
      reply.header("Cache-Control", "no-store");
      reply.header("X-Content-Type-Options", "nosniff");
      return payload;
    });
  if (
    process.env.NODE_ENV !== "production" &&
    !process.env.VERCEL &&
    process.env.SWAGGER_ENABLED !== "false"
  ) {
    const doc = new DocumentBuilder()
      .setTitle("Brava Ilha — API de Notificações")
      .setDescription(
        "Campanhas, caixa de entrada, preferências e processamento de entregas.",
      )
      .setVersion("1.0")
      .addBearerAuth()
      .build();
    SwaggerModule.setup("docs", app, SwaggerModule.createDocument(app, doc));
  }
  app.enableShutdownHooks();
  await app.listen(
    Number(process.env.PORT || 3002),
    process.env.HOST || "0.0.0.0",
  );
}
void bootstrap().catch((error: unknown) => {
  const reason =
    error instanceof StartupConfigError
      ? error.message
      : "Revise as configurações e a conexão com o banco.";
  Logger.error(
    `Falha ao iniciar Notificações. ${reason}`,
    undefined,
    "Bootstrap",
  );
  process.exitCode = 1;
});
