import {
  activityMessage,
  matchTicketMessage,
  poolMessage,
  poolResultMessage,
  renewalMessage,
  ticketMessage,
} from "./automatic-messages";

test.each(["Salvador", "Salvador - BA", "Arena Fonte Nova · Salvador/BA"])(
  "anuncia a cidade da caravana com destino %s",
  (destino) => {
    expect(activityMessage("caravana", { nome: "Viagem", destino })).toEqual({
      title: "O Sport joga, a barra encosta",
      message: "Caravana para Salvador disponível. Garanta sua vaga.",
    });
  },
);

test("usa o nome da viagem quando a Core ainda não envia o destino", () => {
  expect(
    activityMessage("caravana", { nome: "Caravana para Natal" }).message,
  ).toBe("Caravana para Natal. Garanta sua vaga.");
});

test("mantém o confronto do ingresso e distingue o QR de embarque do de entrada", () => {
  expect(matchTicketMessage("Sport × Retrô")).toEqual({
    title: "Seu ingresso chegou!",
    message: "Sport × Retrô — Sigam a banda, 90 minutos de alento!",
  });
  expect(ticketMessage("evento", "Encontro").message).toContain("na entrada");
  expect(ticketMessage("caravana", "Viagem").message).toContain("no embarque");
});

test("preserva os dados do evento, do vencimento e do bolão", () => {
  expect(
    activityMessage("evento", { nome: "Festa da Brava" }).message,
  ).toContain("Festa da Brava");
  expect(renewalMessage("Ouro", "10/02/2027", 5)).toMatchObject({
    title: "Seu plano vence em 5 dias",
    message: expect.stringContaining("Ouro · 10/02/2027"),
  });
  expect(poolMessage("Sport × Retrô", true).message).toContain(
    "23h59 (Brasília)",
  );
  expect(poolResultMessage(true, 50).message).toContain("50 pontos");
  expect(poolResultMessage(false, 15).message).toContain("15 pontos");
});
