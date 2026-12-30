import { z } from "zod";
import type { SendMailOptions } from "nodemailer";

const { renderEmailAcesso } = require("../../templates/email/acesso.cjs") as {
  renderEmailAcesso: (
    template: "confirmacao" | "recuperacao",
    url: string,
  ) => SendMailOptions;
};

export const accountMailSchema = z
  .object({
    to: z.string().email().max(254),
    template: z.enum(["confirmacao", "recuperacao"]),
    token: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[\w.-]+$/),
    origin: z.literal("admin").optional(),
  })
  .strict();

export function renderAccountMail(input: z.infer<typeof accountMailSchema>) {
  const base =
    process.env.FAN_APP_URL ||
    (process.env.NODE_ENV !== "production" ? "http://localhost:5173" : "");
  const url = new URL(
    input.template === "confirmacao" ? "/confirmar-email" : "/redefinir-senha",
    base,
  );
  if (input.template === "recuperacao" && input.origin === "admin")
    url.searchParams.set("origem", "admin");
  url.hash = new URLSearchParams({ token: input.token }).toString();
  return renderEmailAcesso(input.template, url.href);
}
