import { ExecutionContext, ForbiddenException } from "@nestjs/common";
import { AdminGuard } from "./security";

const guard = new AdminGuard();
const withRole = (role: string) =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({ identity: { rolesAdmin: [role] } }),
    }),
  } as ExecutionContext);

test.each(["admin", "admin_master", "presidencia", "marketing", "diretoria"])(
  "permite campanhas para %s",
  (role) => {
    expect(guard.canActivate(withRole(role))).toBe(true);
  },
);
test.each(["recepcao", "fan", ""])("impede campanhas para %s", (role) => {
  expect(() => guard.canActivate(withRole(role))).toThrow(ForbiddenException);
});
