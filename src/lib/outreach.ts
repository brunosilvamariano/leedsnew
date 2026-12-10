import type { Company } from "../data/companies";
import type {
  ProspectProfile,
  ProspectQualification,
} from "./prospect-qualification";

export type WhatsappTarget = {
  digits: string;
  url: string;
  confirmed: boolean;
  label: string;
};

export function isOutreachBlocked(data: {
  doNotContact?: unknown;
  stage?: unknown;
  businessStatus?: unknown;
}) {
  return (
    data.doNotContact === true ||
    ["Ganho", "Perdido", "won", "lost", "closed"].includes(
      String(data.stage),
    ) ||
    ["CLOSED_TEMPORARILY", "CLOSED_PERMANENTLY"].includes(
      String(data.businessStatus),
    )
  );
}

/** Never infer a foreign country code from a local-looking number. */
export function normalizeWhatsappNumber(
  raw: string,
  countryCode?: string,
): string | null {
  const value = raw.trim();
  if (!value || !/^\+?[\d\s().-]+$/.test(value)) return null;
  let digits = value.replace(/\D/g, "");
  const international = value.startsWith("+") || value.startsWith("00");
  if (value.startsWith("00")) digits = digits.slice(2);
  const brazil = !countryCode || countryCode.toUpperCase() === "BR";
  if (!international && brazil && /^(?:[1-9]\d{9}|[1-9]\d{10})$/.test(digits))
    digits = `55${digits}`;
  else if (!international && !brazil) return null;
  if (!/^[1-9]\d{7,14}$/.test(digits) || /^(\d)\1+$/.test(digits)) return null;
  if (
    digits.startsWith("55") &&
    !/^55[1-9]\d(?:[2-5]\d{7}|9\d{8})$/.test(digits)
  )
    return null;
  return digits;
}

function targetNumber(raw: string, countryCode?: string) {
  if (/^https:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.hostname === "wa.me")
        return normalizeWhatsappNumber(
          `+${url.pathname.slice(1)}`,
          countryCode,
        );
      if (
        ["api.whatsapp.com", "web.whatsapp.com"].includes(url.hostname) &&
        url.pathname === "/send"
      ) {
        const phone = url.searchParams.get("phone") || "";
        return normalizeWhatsappNumber(
          phone.startsWith("+") ? phone : `+${phone}`,
          countryCode,
        );
      }
    } catch {
      /* Invalid URL is not a recipient. */
    }
    return null;
  }
  return normalizeWhatsappNumber(raw, countryCode);
}

export function getWhatsappTarget(
  company: Pick<
    Company,
    "whatsapp" | "whatsappLikely" | "phone" | "countryCode"
  >,
): WhatsappTarget | null {
  for (const [raw, confirmed] of [
    [company.whatsapp, true],
    [company.whatsappLikely, false],
    [company.phone, false],
  ] as const) {
    if (!raw) continue;
    if (confirmed) {
      try {
        const short = new URL(raw);
        if (
          short.protocol === "https:" &&
          short.hostname === "wa.link" &&
          /^\/[a-zA-Z0-9]{4,32}\/?$/.test(short.pathname) &&
          !short.username &&
          !short.password &&
          !short.port
        ) {
          return {
            digits: "",
            url: `${short.origin}${short.pathname}`,
            confirmed: true,
            label: "Link de WhatsApp encontrado; confirme o destinatário",
          };
        }
      } catch {
        /* A phone number need not be a URL. */
      }
    }
    const digits = targetNumber(raw, company.countryCode);
    if (digits)
      return {
        digits,
        url: `https://wa.me/${digits}`,
        confirmed,
        label: confirmed
          ? "WhatsApp encontrado"
          : "Número a confirmar no WhatsApp",
      };
  }
  return null;
}

export function buildWhatsappUrl(
  company: Parameters<typeof getWhatsappTarget>[0],
  message: string,
): string | null {
  const target = getWhatsappTarget(company);
  return target
    ? `${target.url}?text=${encodeURIComponent(message.slice(0, 4096))}`
    : null;
}

/** Draft uses observations only; a weak site does not establish intent or budget. */
export function buildProspectMessage(
  company: Company,
  profile: ProspectProfile,
  senderName: string,
  qualification?: ProspectQualification,
): string {
  const sender = profile.sellerName?.trim() || senderName.trim();
  const intro = sender
    ? `Olá, equipe da ${company.name}! Sou ${sender}${profile.companyName?.trim() ? `, da ${profile.companyName.trim()}` : ""}.`
    : `Olá, equipe da ${company.name}! Tudo bem?`;
  const offer =
    profile.offer?.trim() ||
    "criação de sites, landing pages, sistemas e catálogos digitais";
  let observation = `Encontrei a ${company.name}${company.city ? ` em ${company.city}` : ""} e gostaria de entender como vocês recebem pedidos e novos contatos hoje.`;
  if (!company.website)
    observation =
      "O site próprio não está informado na fonte que consultei e queria confirmar isso com vocês.";
  else if (company.websiteStatus === "unreachable")
    observation =
      "Não consegui confirmar o acesso ao endereço do site informado no cadastro e gostaria de conferir se ele continua sendo o de vocês.";
  else if (
    company.websiteStatus === "ok" &&
    company.websiteIssues?.some((issue) => issue.code === "no-mobile")
  )
    observation =
      "Gostaria de conferir como o site funciona para quem tenta pedir um orçamento pelo celular.";
  const question =
    qualification?.question ||
    "Faz sentido conversar sobre alguma melhoria nessa área?";
  return `${intro}\n\n${observation}\n\nTrabalho com ${offer}${profile.benefit?.trim() ? ` para ${profile.benefit.trim()}` : ""}. ${question} Se não for uma prioridade, tudo bem.`;
}
