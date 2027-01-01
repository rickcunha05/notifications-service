import { Module, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { Db } from "./db";
import {
  NotificationsController,
  JobsController,
  HealthController,
  AuthMailController,
} from "./controller";
import { NotificationService } from "./notification.service";
import { WorkerService } from "./worker.service";
import {
  AdminGuard,
  MonitorGuard,
  AuthMailGuard,
  CoreGuard,
  JobGuard,
  UserGuard,
} from "./security";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [".env.local", ".env"],
    }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 120 }]),
  ],
  controllers: [
    NotificationsController,
    JobsController,
    HealthController,
    AuthMailController,
  ],
  providers: [
    Db,
    NotificationService,
    WorkerService,
    AdminGuard,
    MonitorGuard,
    AuthMailGuard,
    CoreGuard,
    JobGuard,
    UserGuard,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class BravaNotificationsModule implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private busy = false;
  constructor(private readonly worker: WorkerService) {}
  onModuleInit() {
    if (
      process.env.NOTIFICATIONS_LOCAL_WORKER === "true" &&
      process.env.NODE_ENV !== "production"
    )
      this.timer = setInterval(() => {
        if (this.busy) return;
        this.busy = true;
        void this.worker
          .tick()
          .catch(() => undefined)
          .finally(() => {
            this.busy = false;
          });
      }, 15000);
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
