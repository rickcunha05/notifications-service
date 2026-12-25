import './load-local-env';
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { BravaNotificationsModule } from './brava/app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(BravaNotificationsModule, new FastifyAdapter({ bodyLimit: 65536 }));
  for (const key of ['DATABASE_URL','AUTH_API_URL','BRAVA_API_URL','NOTIFICATIONS_INTERNAL_SECRET','NOTIFICATIONS_JOB_SECRET']) if (!process.env[key]) throw new Error(`Configure ${key}.`);
  if ((process.env.NOTIFICATIONS_INTERNAL_SECRET?.length ?? 0) < 32 || (process.env.NOTIFICATIONS_JOB_SECRET?.length ?? 0) < 32 || process.env.NOTIFICATIONS_INTERNAL_SECRET === process.env.NOTIFICATIONS_JOB_SECRET) throw new Error('Os segredos de comunicação e job devem ser distintos e ter pelo menos 32 caracteres.');
  const mailSecret = process.env.NOTIFICATIONS_AUTH_EMAIL_SECRET;
  if (mailSecret && (mailSecret.length < 32 || mailSecret === process.env.NOTIFICATIONS_INTERNAL_SECRET || mailSecret === process.env.NOTIFICATIONS_JOB_SECRET)) throw new Error('NOTIFICATIONS_AUTH_EMAIL_SECRET deve ser distinto e ter pelo menos 32 caracteres.');
  const db = new URL(process.env.DATABASE_URL!); if (!['postgres:', 'postgresql:'].includes(db.protocol)) throw new Error('DATABASE_URL deve ser PostgreSQL.');
  for (const key of ['AUTH_API_URL', 'BRAVA_API_URL', 'FAN_APP_URL']) if (process.env[key]) { const url = new URL(process.env[key]!); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')) throw new Error(`${key} inválida.`); }
  const origins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:5174,http://localhost:5175,https://areasociobravailha.vercel.app,https://bravailhaadmin.vercel.app').split(',').map(s => s.trim()).filter(Boolean);
  if (!origins.length || origins.some(o => { try { return new URL(o).origin !== o; } catch { return true; } })) throw new Error('CORS_ORIGINS inválido.');
  app.enableCors({ origin: origins, credentials: true, allowedHeaders: ['Content-Type', 'Authorization'], methods: ['GET', 'POST', 'PUT', 'PATCH', 'OPTIONS'] });
  app.getHttpAdapter().getInstance().addHook('onSend', async (_request, reply, payload) => { reply.header('Cache-Control', 'no-store'); reply.header('X-Content-Type-Options', 'nosniff'); return payload; });
  const doc = new DocumentBuilder().setTitle('Brava Ilha — API de Notificações').setDescription('Campanhas, caixa de entrada, preferências e processamento de entregas.').setVersion('1.0').addBearerAuth().build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc));
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT || 3002), process.env.HOST || '0.0.0.0');
}
void bootstrap().catch(error => { Logger.error(error instanceof Error ? error.message : 'Falha de inicialização.', undefined, 'Bootstrap'); process.exitCode = 1; });
