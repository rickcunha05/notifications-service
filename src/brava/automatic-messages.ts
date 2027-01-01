type Activity = { nome: string; destino?: string | null };

export function activityMessage(type: "evento" | "caravana", item: Activity) {
  if (type === "evento") {
    return {
      title: "Tem encontro da Brava!",
      message: `${item.nome}. Confira os detalhes e venha com a gente!`,
    };
  }

  // O Admin pode preencher o destino como "Estádio · Cidade/UF".
  const location = item.destino?.split("·").at(-1)?.trim();
  const city = location?.replace(/\s*(?:\/|\s-\s)\s*[A-Z]{2}$/i, "").trim();
  return {
    title: "O Sport joga, a barra encosta",
    message: city
      ? `Caravana para ${city} disponível. Garanta sua vaga.`
      : `${item.nome}. Garanta sua vaga.`,
  };
}

export function matchTicketMessage(confronto: string) {
  return {
    title: "Seu ingresso chegou!",
    message: `${confronto} — Sigam a banda, 90 minutos de alento!`,
  };
}

export function ticketMessage(tipo: string, nome: string) {
  return {
    title:
      tipo === "caravana" ? "Hoje é dia de pegar a estrada!" : "É hoje, Brava!",
    message: `${nome}. Abra Meus ingressos e apresente seu QR Code ${
      tipo === "caravana" ? "no embarque" : "na entrada"
    }.`,
  };
}

export function renewalMessage(plan: string, when: string, days: number) {
  return {
    title: days ? `Seu plano vence em ${days} dias` : "Seu plano vence hoje",
    message: `${plan} · ${when}. Renove e continue com a Brava!`,
  };
}

export function poolMessage(confronto: string, last: boolean) {
  return {
    title: last ? "Última chance!" : "Bolão aberto!",
    message: last
      ? `${confronto}. Dê seu palpite no bolão da Brava até hoje às 23h59 (Brasília).`
      : `${confronto}. Qual é o seu palpite? Jogue com a Brava!`,
  };
}

export function poolResultMessage(exato: boolean, pontos: number) {
  return {
    title: exato ? "Na mosca!" : "Você acertou o resultado!",
    message: `${
      exato ? "Você cravou o placar e ganhou" : "Você ganhou"
    } ${pontos} ${pontos === 1 ? "ponto" : "pontos"} no bolão da Brava!`,
  };
}
