import type { Company } from "@/data/companies";

export type ProspectProfile = {
  sellerName: string;
  companyName: string;
  offer: string;
  benefit: string;
  targetNiches: string[];
  targetCities: string[];
  excludedNiches: string[];
  minReviews: number;
  service: "websites" | "general";
};

export const defaultProspectProfile: ProspectProfile = {
  sellerName: "",
  companyName: "",
  offer: "sites, landing pages, sistemas e catálogos digitais",
  benefit: "facilitar pedidos, orçamentos e o contato com clientes",
  targetNiches: [],
  targetCities: [],
  excludedNiches: [],
  minReviews: 5,
  service: "websites",
};

export type ProspectQualification = {
  score: number;
  priority: "Alta" | "Média" | "Baixa" | "Não abordar";
  fit: number;
  need: number;
  reach: number;
  evidence: number;
  reasons: string[];
  cautions: string[];
  angle: string;
  question: string;
};

const normalize = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const clamp = (value: number) =>
  Math.round(Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0)));
const useful = (value?: string) =>
  Boolean(value?.trim() && value.trim() !== "—");
const sameNiche = (a: string, b: string) => {
  const first = normalize(a),
    second = normalize(b);
  return Boolean(
    first &&
    second &&
    (first === second ||
      (first.length >= 4 &&
        second.length >= 4 &&
        (` ${first} `.includes(` ${second} `) ||
          ` ${second} `.includes(` ${first} `)))),
  );
};

/** Initial prioritization from observable signals; never a probability of purchase. */
export function qualifyCompany(
  company: Company & { doNotContact?: boolean },
  profile: ProspectProfile = defaultProspectProfile,
  wonClients: Company[] = [],
): ProspectQualification {
  const reasons: string[] = [];
  const cautions: string[] = [];
  let fit = 65;
  const hasTargets = profile.targetNiches.some(useful);
  if (hasTargets) {
    const matches = profile.targetNiches.some((niche) =>
      sameNiche(company.niche, niche),
    );
    fit = matches ? 90 : 25;
    (matches ? reasons : cautions).push(
      matches
        ? "Segmento corresponde ao perfil de cliente escolhido."
        : "Segmento fora do perfil escolhido; confirme a adequação da oferta.",
    );
  } else {
    cautions.push(
      "Defina os segmentos que você atende para avaliar a adequação da oferta.",
    );
  }
  if (profile.targetCities.some(useful)) {
    const matches = profile.targetCities.some(
      (city) => normalize(city) === normalize(company.city),
    );
    fit += matches ? 10 : -25;
    (matches ? reasons : cautions).push(
      matches
        ? "Cidade está na sua área de atendimento."
        : "Cidade fora da área de atendimento escolhida.",
    );
  }

  // Only actual won clients supplied by the CRM are used; no similarity claim about revenue or intent.
  const comparable = wonClients.filter(
    (client) =>
      client.id !== company.id && sameNiche(client.niche, company.niche),
  );
  if (comparable.length) {
    fit += 7;
    reasons.push(
      `Mesmo segmento de ${comparable.length} cliente(s) marcado(s) como Ganho no seu CRM.`,
    );
    if (
      comparable.some(
        (client) =>
          useful(client.city) &&
          normalize(client.city) === normalize(company.city),
      )
    ) {
      fit += 3;
      reasons.push("Há cliente ganho do mesmo segmento e da mesma cidade.");
    }
    cautions.push(
      "Semelhança com clientes ganhos não confirma orçamento, interesse ou intenção de compra.",
    );
  }

  let need = 25;
  let angle =
    "Entender como a empresa resolve hoje a necessidade atendida pela sua oferta.";
  let question =
    "Como vocês organizam pedidos e orçamentos hoje? Há alguma tarefa manual que gostariam de simplificar?";
  if (profile.service === "websites") {
    if (!useful(company.website)) {
      need = 75;
      reasons.push("Site próprio não informado na fonte consultada.");
      cautions.push(
        "Confirme se a empresa possui outro site antes de propor a criação de um.",
      );
      angle =
        "Verificar como chegam os pedidos e se uma página própria facilitaria os orçamentos.";
      question =
        "Vocês já têm um site próprio? Como os clientes pedem orçamento hoje?";
    } else if (company.websiteStatus === "unreachable") {
      need = 80;
      reasons.push("O site não respondeu à verificação automática.");
      cautions.push(
        "Abra o site manualmente antes de mencionar uma indisponibilidade ao cliente.",
      );
      angle =
        "Conferir a disponibilidade do site e o caminho até o pedido de orçamento.";
      question =
        "O site ainda é um canal importante para os pedidos de vocês? Quem cuida dele hoje?";
    } else if (
      company.websiteStatus === "ok" &&
      typeof company.websiteHealth === "number"
    ) {
      need = clamp(100 - company.websiteHealth);
      if (need >= 30) {
        reasons.push(
          "A verificação automática encontrou pontos do site que merecem revisão.",
        );
        angle =
          "Revisar os pontos observados e confirmar se atrapalham quem tenta entrar em contato.";
        question =
          "Os clientes conseguem pedir orçamento pelo celular com facilidade?";
      } else {
        cautions.push(
          "A verificação inicial não encontrou uma necessidade forte de refazer o site.",
        );
        angle =
          "Entender se um catálogo, página de campanha ou sistema simples resolveria uma dificuldade real além do site atual.";
        question =
          "Além do site, como vocês organizam pedidos e orçamentos? Há alguma etapa manual que gostariam de simplificar?";
      }
      cautions.push(
        "A nota do site vem de sinais no HTML; não mede conversão, vendas ou experiência completa.",
      );
    } else {
      need = 20;
      cautions.push(
        "Site ainda não analisado; necessidade de melhoria não confirmada.",
      );
    }
  } else {
    cautions.push(
      "A necessidade da sua oferta precisa ser confirmada em conversa; a fonte não informa intenção de compra.",
    );
  }

  const channels = [
    useful(company.whatsapp),
    useful(company.email),
    useful(company.phone),
    useful(company.instagram),
  ].filter(Boolean).length;
  let reach = useful(company.whatsapp)
    ? 75
    : useful(company.email)
      ? 65
      : useful(company.phone)
        ? 55
        : useful(company.instagram)
          ? 40
          : 0;
  if (channels > 1) reach += Math.min(20, (channels - 1) * 10);
  if (reach)
    reasons.push(
      "Existe um canal público para iniciar uma conversa individual.",
    );
  else
    cautions.push(
      "Nenhum canal de contato confirmado; encontre um contato antes de abordar.",
    );
  if (company.whatsappLikely && !company.whatsapp)
    cautions.push(
      "WhatsApp apenas provável; um telefone público não confirma cadastro no WhatsApp.",
    );

  let evidence = 0;
  if (company.businessStatus === "OPERATIONAL") {
    evidence += 35;
    reasons.push("Google informa que o estabelecimento está operacional.");
  } else if (!company.businessStatus)
    cautions.push("Situação de funcionamento não informada pela fonte.");
  const reviews = Math.max(0, company.reviewCount ?? 0);
  if (reviews >= 50) evidence += 35;
  else if (reviews >= 10) evidence += 25;
  else if (reviews > 0) evidence += 10;
  if (reviews)
    reasons.push(
      `${reviews} avaliação(ões) públicas no Google; não equivalem a faturamento ou orçamento disponível.`,
    );
  const minimum = Number.isFinite(profile.minReviews)
    ? Math.max(0, profile.minReviews)
    : 0;
  if (reviews < minimum)
    cautions.push(
      `Abaixo da referência de ${minimum} avaliações; confirme atividade e capacidade de investimento.`,
    );
  if (company.websiteStatus === "ok") evidence += 20;
  if (typeof company.rating === "number" && reviews >= 5 && company.rating >= 4)
    evidence += 10;
  if (!company.observedAt)
    cautions.push(
      "Data da consulta não registrada; confira se os dados continuam atuais.",
    );
  else if (Date.now() - Date.parse(company.observedAt) > 30 * 86400_000)
    cautions.push(
      "Consulta feita há mais de 30 dias; atualize os dados antes da abordagem.",
    );

  fit = clamp(fit);
  need = clamp(need);
  reach = clamp(reach);
  evidence = clamp(evidence);
  let score = clamp(fit * 0.3 + need * 0.3 + reach * 0.2 + evidence * 0.2);
  if (!reach) score = Math.min(score, 39);
  if (hasTargets && fit < 50) score = Math.min(score, 49);
  if (reviews < minimum) score = Math.min(score, 69);
  let priority: ProspectQualification["priority"] =
    score >= 70 && fit >= 65 && need >= 45 && reach >= 45 && evidence >= 40
      ? "Alta"
      : score >= 45
        ? "Média"
        : "Baixa";
  const excluded = profile.excludedNiches.some((niche) =>
    sameNiche(company.niche, niche),
  );
  if (
    company.doNotContact ||
    excluded ||
    company.businessStatus === "CLOSED_PERMANENTLY" ||
    company.businessStatus === "CLOSED_TEMPORARILY"
  ) {
    score = 0;
    priority = "Não abordar";
    cautions.unshift(
      company.doNotContact
        ? "Contato bloqueado: respeite o pedido de não receber mensagens."
        : excluded
          ? "Segmento excluído no seu perfil de prospecção."
          : company.businessStatus === "CLOSED_PERMANENTLY"
            ? "Google informa encerramento permanente."
            : "Google informa fechamento temporário; aguarde e confirme a reabertura.",
    );
  }
  return {
    score,
    priority,
    fit,
    need,
    reach,
    evidence,
    reasons,
    cautions,
    angle,
    question,
  };
}
