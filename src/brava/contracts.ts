import { z } from "zod";
export const categories = [
  "evento",
  "ingresso",
  "caravana",
  "cobranca",
  "campanha",
  "aviso",
] as const;
export const icons = [
  "brava",
  "evento",
  "ingresso",
  "caravana",
  "cobranca",
  "campanha",
] as const;
export const destinations = [
  "nenhum",
  "ingressos",
  "eventos",
  "caravanas",
  "pagamentos",
  "parceiros",
] as const;
export const groups = [
  "atividades",
  "ingressos",
  "associacao",
  "campanhas",
  "marketing",
] as const;
export const categoryGroup: Record<
  typeof categories[number] | "bolao",
  typeof groups[number]
> = {
  bolao: "atividades",
  evento: "atividades",
  caravana: "atividades",
  ingresso: "ingressos",
  cobranca: "associacao",
  campanha: "marketing",
  aviso: "campanhas",
};
export const audienceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("todos") }).strict(),
  z.object({ type: z.literal("nao_socios") }).strict(),
  z.object({ type: z.literal("socios") }).strict(),
  z.object({ type: z.literal("plano"), planId: z.string().uuid() }).strict(),
  z
    .object({
      type: z.literal("setor"),
      setor: z.enum(["banda_do_mangue", "material_1905", "marketing"]),
    })
    .strict(),
]);
export const channelsSchema = z
  .object({ app: z.boolean(), push: z.boolean(), email: z.boolean() })
  .strict()
  .refine((v) => v.app || v.push || v.email, "Selecione pelo menos um canal.");
export const campaignSchema = z
  .object({
    title: z.string().trim().min(3).max(100),
    message: z.string().trim().min(5).max(500),
    category: z.enum(categories),
    icon: z.enum(icons).default("brava"),
    destination: z.enum(destinations),
    audience: audienceSchema,
    channels: channelsSchema,
    targetId: z.uuid().nullish(),
    scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();
export type CampaignInput = z.infer<typeof campaignSchema>;
const items = z
  .array(
    z
      .object({
        category: z.enum(groups),
        app: z.boolean(),
        push: z.boolean(),
        email: z.boolean(),
      })
      .strict(),
  )
  .min(groups.length - 1)
  .max(groups.length)
  .refine(
    (list) =>
      new Set(list.map((i) => i.category)).size === list.length &&
      groups.every(
        (group) =>
          group === "marketing" || list.some((i) => i.category === group),
      ),
    "Categorias duplicadas ou ausentes.",
  );
export const preferenceSchema = z.object({ items }).strict();
export const subscriptionSchema = z
  .object({
    endpoint: z.string().url().max(2048),
    keys: z
      .object({
        p256dh: z.string().regex(/^[\w-]{87}$/),
        auth: z.string().regex(/^[\w-]{22}$/),
      })
      .strict(),
    items: items
      .refine(
        (list) => list.some((item) => item.push),
        "Escolha uma categoria de push.",
      )
      .optional(),
  })
  .strict();
export const oneSignalDevice = z
  .object({ subscriptionId: z.string().uuid() })
  .strict();
export const oneSignalRegistration = oneSignalDevice
  .extend({
    oneSignalId: z.string().uuid(),
    token: z.string().min(16).max(4096),
    items: items.refine(
      (list) => list.some((item) => item.push),
      "Escolha uma categoria de push.",
    ),
  })
  .strict();
export function routeFor(destination: string, targetId?: string | null) {
  const id = z.uuid().safeParse(targetId);
  if (destination === "ingressos" && id.success)
    return "/app/ingressos?id=" + id.data;
  if (destination === "bolao")
    return id.success ? "/app/jogos/" + id.data + "/ingressos" : "/app/jogos";
  if (destination === "eventos" || destination === "caravanas")
    return "/app/" + destination + (id.success ? "?id=" + id.data : "");
  return (
    new Map([
      ["ingressos", "/app/ingressos"],
      ["pagamentos", "/app/pagamentos"],
      ["parceiros", "/app/parceiros"],
    ]).get(destination) ?? "/app"
  );
}
