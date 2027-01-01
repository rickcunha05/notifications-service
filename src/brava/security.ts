import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { timingSafeEqual } from "node:crypto";

export type Identity = { id: string; rolesAdmin: string[] };
export function checkSecret(provided: unknown, expected: string | undefined) {
  if (!expected || expected.length < 32 || typeof provided !== "string")
    return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
@Injectable()
export class UserGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const value = req.headers.authorization;
    if (
      typeof value !== "string" ||
      !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value) ||
      value.length > 8192
    )
      throw new UnauthorizedException("Sessão inválida.");
    let response: Response;
    try {
      response = await fetch(
        `${process.env.AUTH_API_URL!.replace(/\/$/, "")}/me`,
        {
          headers: { authorization: value, accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(8000),
        },
      );
    } catch {
      throw new ServiceUnavailableException("Autenticação indisponível.");
    }
    if (response.status === 401 || response.status === 403)
      throw new UnauthorizedException("Sessão inválida ou expirada.");
    if (
      !response.ok ||
      !response.headers.get("content-type")?.includes("application/json")
    )
      throw new ServiceUnavailableException("Autenticação indisponível.");
    const data: unknown = await response.json();
    if (
      !data ||
      typeof data !== "object" ||
      typeof (data as Identity).id !== "string" ||
      !Array.isArray((data as Identity).rolesAdmin)
    )
      throw new ServiceUnavailableException(
        "Resposta de autenticação inválida.",
      );
    req.identity = {
      id: (data as Identity).id,
      rolesAdmin: (data as Identity).rolesAdmin,
    };
    return true;
  }
}
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const user = context.switchToHttp().getRequest().identity as
      | Identity
      | undefined;
    if (
      !user?.rolesAdmin.some((r) =>
        [
          "admin_master",
          "admin",
          "presidencia",
          "diretoria",
          "marketing",
        ].includes(r),
      )
    )
      throw new ForbiddenException("Acesso administrativo necessário.");
    return true;
  }
}
@Injectable()
export class MonitorGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const identity = context.switchToHttp().getRequest().identity as
      | Identity
      | undefined;
    if (!identity?.rolesAdmin.includes("admin_master")) {
      throw new ForbiddenException("Monitoramento restrito ao Admin master.");
    }
    return true;
  }
}
@Injectable()
export class CoreGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const key = context.switchToHttp().getRequest().headers[
      "x-notifications-key"
    ];
    if (!checkSecret(key, process.env.NOTIFICATIONS_INTERNAL_SECRET))
      throw new UnauthorizedException();
    return true;
  }
}
@Injectable()
export class JobGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const token =
      typeof req.headers.authorization === "string"
        ? req.headers.authorization.replace(/^Bearer /, "")
        : "";
    if (!checkSecret(token, process.env.NOTIFICATIONS_JOB_SECRET))
      throw new UnauthorizedException();
    return true;
  }
}
@Injectable()
export class AuthMailGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const token =
      typeof req.headers.authorization === "string"
        ? req.headers.authorization.replace(/^Bearer /, "")
        : "";
    if (!checkSecret(token, process.env.NOTIFICATIONS_AUTH_EMAIL_SECRET))
      throw new UnauthorizedException();
    return true;
  }
}
