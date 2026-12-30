import { existsSync } from "node:fs";
import { renderAccountMail } from "./account-mail";

it.each(["confirmacao", "recuperacao"] as const)(
  "renderiza HTML, texto e emblema para %s",
  (template) => {
    const message = renderAccountMail({
      to: "fan@example.test",
      template,
      origin: "admin",
      token: "synthetic-link",
    });
    const href = String(message.text).match(/https?:\/\/\S+/)![0];
    const url = new URL(href);
    expect(url.pathname).toBe(
      template === "confirmacao" ? "/confirmar-email" : "/redefinir-senha",
    );
    expect(url.searchParams.get("origem")).toBe(
      template === "recuperacao" ? "admin" : null,
    );
    expect(url.hash).toBe("#token=synthetic-link");
    expect(String(message.html)).toContain(href);
    expect(existsSync(String(message.attachments?.[0].path))).toBe(true);
  },
);
