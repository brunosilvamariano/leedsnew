import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export type WebsiteStatus = "ok" | "unreachable" | "unknown";

export type SiteIssue = {
  code: string;
  label: string;
};

export type SiteCheck = {
  /** ok = analisado; unreachable = fora do ar ou com erro; unknown = bloqueou a análise. */
  status: WebsiteStatus;
  /** 0–100, quanto maior melhor. Ausente quando o site não pôde ser analisado. */
  health?: number;
  issues: SiteIssue[];
  responseMs?: number;
  /** Motivo quando o site não pôde ser analisado (ex.: recusou a análise automática). */
  note?: string;
};

export type WebsiteSignals = {
  instagram?: string;
  whatsapp?: string;
  email?: string;
  /** O site tem botão de WhatsApp carregado por script, mas o número não aparece no HTML. */
  whatsappWidget?: boolean;
  /** true quando o conteúdo da página foi realmente lido: só então "não achou" significa "não tem no site". */
  checked?: boolean;
  site?: SiteCheck;
};

/** Código internacional de cada país atendido, para completar números escritos sem o "+". */
export const CALLING_CODES: Record<string, string> = {
  BR: "55",
  PT: "351",
  ES: "34",
  IT: "39",
  FR: "33",
  DE: "49",
  GB: "44",
  IE: "353",
  NL: "31",
  BE: "32",
  LU: "352",
  CH: "41",
  AT: "43",
};

const INSTAGRAM_RESERVED = new Set([
  "p",
  "reel",
  "reels",
  "explore",
  "accounts",
  "stories",
  "tv",
  "about",
  "developer",
  "legal",
  "direct",
  "web",
  "share",
  "sharer",
  "emails",
  "challenge",
  "privacy",
  "static",
  "embed.js",
  "embed",
  "oauth",
  "api",
  "graphql",
  "ar",
  "topics",
]);

const JUNK_EMAIL_DOMAINS =
  /(?:^|\.)(?:sentry\.io|wixpress\.com|sentry-next\.wixpress\.com|example\.(?:com|org|net)|domain\.com|email\.com|yourdomain\.com|seudominio\.com(?:\.br)?|dominio\.(?:com|pt)|test\.com|mysite\.com|company\.com|godaddy\.com|wordpress\.(?:com|org)|w3\.org|schema\.org|jquery\.com|cloudflare\.com|googleapis\.com|gstatic\.com|sentry\.wixpress\.com)$/i;
const ASSET_EXTENSION =
  /\.(?:png|jpe?g|gif|svg|webp|avif|ico|css|js|mjs|json|woff2?|ttf|mp4|webm)$/i;

/** Desfaz os escapes mais comuns em HTML e JSON embutido ("https:\/\/wa.me\/..." e "&amp;"). */
function normalizeMarkup(html: string) {
  return html
    .replace(/\\u002[fF]/g, "/")
    .replace(/\\\//g, "/")
    .replace(/&amp;/gi, "&")
    .replace(/&#x2[fF];|&#47;/g, "/")
    .replace(/&#64;|&#x40;/gi, "@");
}

function phoneDigits(value: string) {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {}
  const digits = decoded.replace(/\D/g, "");
  return digits.length >= 9 && digits.length <= 15 ? `+${digits}` : undefined;
}

/** Créditos de quem fez o site ("desenvolvido por @agencia"): o perfil ali não é o da empresa. */
const CREDIT_CONTEXT =
  /desenvolvid[oa]|feito\s+(?:por|com)|criad[oa]\s+por|cria[çc][aã]o\s+(?:de\s+site|por)|site\s+por|made\s+by|developed\s+by|designed\s+by|design\s+by|powered\s+by|desarrollad[oa]|realizzat[oa]|r[ée]alis[ée]\s+par/i;

function plainText(markup: string) {
  return markup
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/\s+/g, " ");
}

function hostCore(host?: string) {
  const parts = (host ?? "")
    .toLowerCase()
    .replace(/^www\./, "")
    .split(".");
  return parts[0] ?? "";
}

export function findInstagram(markup: string, siteHost?: string) {
  const text = normalizeMarkup(markup);
  const scores = new Map<string, { handle: string; score: number }>();
  const add = (raw: string, weight: number) => {
    const handle = raw.replace(/\.+$/, "");
    const key = handle.toLowerCase();
    if (!handle || INSTAGRAM_RESERVED.has(key)) return;
    const current = scores.get(key);
    scores.set(key, { handle, score: (current?.score ?? 0) + weight });
  };

  const linkPattern =
    /(?:https?:)?\/\/(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\/([A-Za-z0-9._]{1,30})(?=[/?#"'\s<>&),\]]|$)/gi;
  for (const match of text.matchAll(linkPattern)) {
    // O texto logo antes do link diz se é crédito de quem fez o site.
    const before = plainText(
      text.slice(Math.max(0, (match.index ?? 0) - 220), match.index),
    ).slice(-60);
    add(match[1], CREDIT_CONTEXT.test(before) ? 0 : 1);
  }

  // "Siga @empresa no Instagram" ou "Instagram: @empresa", sem link.
  const plain = plainText(text);
  const mentionPattern =
    /(?:instagram|insta|\big\b)[^@]{0,30}(?<![\w.])@([A-Za-z0-9._]{2,30})|(?<![\w.@])@([A-Za-z0-9._]{2,30})(?=[^@]{0,30}\b(?:instagram|insta)\b)/gi;
  for (const match of plain.matchAll(mentionPattern)) {
    const handle = match[1] ?? match[2];
    const before = plain.slice(
      Math.max(0, (match.index ?? 0) - 90),
      match.index,
    );
    if (handle && !CREDIT_CONTEXT.test(before)) add(handle, 1);
  }

  // Perfil com o mesmo nome do domínio é quase sempre o da empresa.
  const core = hostCore(siteHost).replace(/[^a-z0-9]/g, "");
  if (core.length >= 4) {
    for (const entry of scores.values()) {
      const handle = entry.handle.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (entry.score > 0 && (handle.includes(core) || core.includes(handle)))
        entry.score += 2;
    }
  }

  const best = [...scores.values()]
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)[0];
  return best ? `@${best.handle}` : undefined;
}

/** Lê um número de telefone num trecho de texto. Sem "+", completa com o código do país. */
function parsePhone(fragment: string, countryCode?: string) {
  const country = countryCode?.toUpperCase();
  if (!country || country === "BR") {
    const candidates = [
      ...fragment.matchAll(
        /(?<!\d)(?:\+?\s*55[\s.-]*)?\(?(\d{2})\)?[\s.-]*(9?\s?\d{4})[\s.-]?(\d{4})(?!\d)/g,
      ),
    ];
    // Celular (9 dígitos) primeiro: é o formato mais usado no WhatsApp.
    const sorted = candidates.sort(
      (a, b) => b[2].replace(/\D/g, "").length - a[2].replace(/\D/g, "").length,
    );
    for (const match of sorted) {
      const local = `${match[1]}${match[2]}${match[3]}`.replace(/\D/g, "");
      if (/^[1-9]{2}(?:9\d{8}|[2-5]\d{7})$/.test(local)) return `+55${local}`;
    }
    if (country === "BR") return undefined;
  }
  for (const match of fragment.matchAll(
    /(\+\s?\d{1,3})?[\s.-]?\(?\d{2,4}\)?(?:[\s.-]?\d{2,4}){2,4}/g,
  )) {
    const digits = match[0].replace(/\D/g, "");
    if (match[1]) {
      if (digits.length >= 9 && digits.length <= 15) return `+${digits}`;
      continue;
    }
    const code = country ? CALLING_CODES[country] : undefined;
    const local = digits.replace(/^0+/, "");
    if (code && local.length >= 8 && local.length <= 11)
      return `+${code}${local}`;
  }
  return undefined;
}

const WHATSAPP_WORD =
  /whats\s*app|\bzap\b|\bwpp\b|\bwhats\b|fa-whatsapp|bi-whatsapp|icon-whatsapp|whatsapp-icon/gi;

/** Número escrito como texto perto da palavra WhatsApp (ou do ícone), o formato mais comum em sites brasileiros. */
function findWhatsappInText(text: string, countryCode?: string) {
  for (const match of text.matchAll(WHATSAPP_WORD)) {
    const index = match.index ?? 0;
    // Números de botões "tel:" entram como texto para serem lidos junto do ícone.
    const read = (from: number, to: number) =>
      plainText(
        text.slice(from, to).replace(/tel:([+\d\s().-]{8,25})/gi, "> $1 <"),
      );
    const after = parsePhone(read(index, index + 280), countryCode);
    if (after) return after;
    const before = parsePhone(
      read(Math.max(0, index - 220), index),
      countryCode,
    );
    if (before) return before;
  }
  return undefined;
}

/** Botões flutuantes de WhatsApp que guardam o número fora do HTML. */
const WHATSAPP_WIDGET =
  /getbutton\.io|elfsight\.com[^"']*whatsapp|whatsapp[^"']*elfsight|static\.zotabox|callbell|wati\.io\/widget|chaty|tidio|smartsupp[^"']*whatsapp|joinchat|wa-widget|whatsapp-widget|floating-whatsapp/i;

export function findWhatsapp(markup: string, countryCode?: string) {
  const text = normalizeMarkup(markup);
  const patterns = [
    /wa\.me\/\+?(\d{9,15})(?!\d)/i,
    /(?:api|web)\.whatsapp\.com\/send\/?\?[^"'<>\s]*?\bphone=([+\d%\s-]{9,30})/i,
    /whatsapp:\/\/send\/?\?[^"'<>\s]*?\bphone=([+\d%\s-]{9,30})/i,
  ];
  for (const pattern of patterns) {
    const found = text.match(pattern)?.[1];
    const phone = found ? phoneDigits(found) : undefined;
    if (phone) return phone;
  }

  // Plugins de WordPress (Joinchat, Click to Chat, WhatsApp Chat) guardam o número em JSON, sem link wa.me no HTML.
  const plugin = text.search(
    /joinchat|ht_ctc|ht-ctc|wa__btn|wws-|whatsapp-?(?:chat|button|widget)|wp-whatsapp|qlwapp/i,
  );
  if (plugin >= 0) {
    const nearby = text.slice(Math.max(0, plugin - 300), plugin + 2500);
    const found = nearby.match(
      /["']?(?:telephone|number|phone|whatsapp_?number|wa_?number)["']?\s*[:=]\s*["']\+?(\d[\d\s-]{8,18})["']/i,
    )?.[1];
    const phone = found ? phoneDigits(found) : undefined;
    if (phone) return phone;
  }

  // Links curtos sem número visível ainda provam que a empresa atende por WhatsApp.
  const short = text.match(
    /https?:\/\/(?:wa\.link\/[A-Za-z0-9]+|wa\.me\/message\/[A-Za-z0-9]+|wa\.me\/c\/\d+)/i,
  )?.[0];
  if (short) return short;

  return findWhatsappInText(text, countryCode);
}

function decodeCloudflareEmail(hex: string) {
  if (!/^[0-9a-f]{4,}$/i.test(hex) || hex.length % 2) return undefined;
  const key = Number.parseInt(hex.slice(0, 2), 16);
  let email = "";
  for (let index = 2; index < hex.length; index += 2)
    email += String.fromCharCode(
      Number.parseInt(hex.slice(index, index + 2), 16) ^ key,
    );
  return email;
}

function validEmail(value: string) {
  const email = value
    .trim()
    .replace(/^mailto:/i, "")
    .toLowerCase();
  const match = email.match(
    /^[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})$/i,
  );
  if (!match) return undefined;
  if (ASSET_EXTENSION.test(email) || JUNK_EMAIL_DOMAINS.test(match[1]))
    return undefined;
  return email;
}

export function findEmail(markup: string, siteHost?: string) {
  const text = normalizeMarkup(markup);
  const candidates: string[] = [];
  for (const match of text.matchAll(/mailto:([^?"'\s<>]+)/gi)) {
    let value = match[1];
    try {
      value = decodeURIComponent(value);
    } catch {}
    const email = validEmail(value);
    if (email) candidates.push(email);
  }
  // Cloudflare esconde e-mails ("[email protected]") e guarda o endereço codificado.
  for (const match of text.matchAll(
    /data-cfemail=["']([0-9a-f]+)["']|email-protection#([0-9a-f]+)/gi,
  )) {
    const email = validEmail(decodeCloudflareEmail(match[1] ?? match[2]) ?? "");
    if (email) candidates.push(email);
  }
  for (const match of text.matchAll(
    /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi,
  )) {
    const email = validEmail(match[0]);
    if (email) candidates.push(email);
  }
  if (!candidates.length) return undefined;
  const host = siteHost?.toLowerCase().replace(/^www\./, "");
  // Prefere o e-mail do próprio domínio do site (geral@empresa.pt) a endereços de parceiros.
  return (
    (host &&
      candidates.find(
        (email) =>
          email.endsWith(`@${host}`) ||
          email.split("@")[1]?.endsWith(`.${host}`),
      )) ||
    candidates[0]
  );
}

/** Extrai Instagram, WhatsApp e e-mail de uma página (HTML) ou de um link. */
export function extractContactSignals(
  markup: string,
  siteHost?: string,
  countryCode?: string,
): WebsiteSignals {
  const whatsapp = findWhatsapp(markup, countryCode);
  return {
    instagram: findInstagram(markup, siteHost),
    whatsapp,
    email: findEmail(markup, siteHost),
    whatsappWidget:
      !whatsapp && WHATSAPP_WIDGET.test(markup) ? true : undefined,
  };
}

/** Procura no HTML o link da página de contacto do próprio site. */
function findContactPage(html: string, base: URL) {
  const text = normalizeMarkup(html);
  const pattern =
    /href\s*=\s*["']([^"'#]*(?:contact|contacto|contato|contactos|contatos|kontakt|contatti|contactez|contacteer|fale-conosco|faleconosco|onde-estamos|impressum)[^"'#]*)["']/gi;
  for (const match of text.matchAll(pattern)) {
    try {
      const url = new URL(match[1], base);
      if (
        url.hostname === base.hostname &&
        url.pathname !== base.pathname &&
        /^https?:$/.test(url.protocol)
      )
        return url;
    } catch {}
  }
  return undefined;
}

function isPrivateIpv4(address: string) {
  const parts = address.split(".").map(Number);
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  )
    return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 2) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0) ||
    a >= 224
  );
}

function isPrivateIp(address: string) {
  const normalized = address.toLowerCase();
  if (isIP(normalized) === 4) return isPrivateIpv4(normalized);
  if (isIP(normalized) !== 6) return true;

  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (mapped) return isPrivateIpv4(mapped);
  // IPv4 mapeado em hexadecimal (::ffff:7f00:1) e prefixo NAT64 apontam para IPv4.
  if (normalized.startsWith("::ffff:") || normalized.startsWith("64:ff9b:"))
    return true;

  return (
    normalized === "::" ||
    normalized === "::1" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    normalized.startsWith("fe8") ||
    normalized.startsWith("fe9") ||
    normalized.startsWith("fea") ||
    normalized.startsWith("feb") ||
    normalized.startsWith("ff") ||
    normalized.startsWith("2001:db8")
  );
}

async function validatePublicHttpUrl(value: string) {
  const parsed = new URL(value);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error("UNSAFE_WEBSITE_PROTOCOL");
  if (parsed.username || parsed.password)
    throw new Error("UNSAFE_WEBSITE_CREDENTIALS");

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new Error("UNSAFE_WEBSITE_HOST");
  }

  const directIp = isIP(hostname);
  if (directIp) {
    if (isPrivateIp(hostname)) throw new Error("UNSAFE_WEBSITE_IP");
    return parsed;
  }

  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (
    !addresses.length ||
    addresses.some(({ address }) => isPrivateIp(address))
  )
    throw new Error("UNSAFE_WEBSITE_DNS");
  return parsed;
}

const FETCH_TIMEOUT_MS = 7000;

async function fetchPublicWebsite(value: string) {
  let current = await validatePublicHttpUrl(value);

  for (let redirect = 0; redirect <= 3; redirect += 1) {
    const response = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        // Identificação honesta: um endereço "localhost" no agente parecia suspeito a alguns firewalls.
        "User-Agent":
          "Mozilla/5.0 (compatible; BizPeek/1.0; verificação de presença digital)",
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "pt-PT,pt;q=0.9,en;q=0.8",
      },
      cache: "no-store",
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || redirect === 3) return null;
      current = await validatePublicHttpUrl(
        new URL(location, current).toString(),
      );
      continue;
    }

    return { response, url: current };
  }

  return null;
}

async function readLimitedText(response: Response, maxChars: number) {
  // Lê só o início da página; um site enorme não deve consumir memória do servidor.
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (text.length < maxChars) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel().catch(() => {});
  return text.slice(0, maxChars);
}

/** Países usados para sugerir uma revisão manual de privacidade; não é avaliação jurídica. */
const GDPR_COUNTRIES = new Set([
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
  "IS",
  "LI",
  "NO",
  "GB",
  "CH",
]);

/** Marcadores locais procurados no HTML inicial, sem concluir obrigação ou conformidade. */
const LEGAL_NOTICE: Record<
  string,
  { pattern: RegExp; label: string; penalty: number }
> = {
  PT: {
    pattern: /livroreclamacoes|livro\s+de\s+reclama/i,
    label: "Link para o Livro de Reclamações não identificado no HTML",
    penalty: 10,
  },
  DE: {
    pattern: /impressum/i,
    label: "Link para Impressum não identificado no HTML",
    penalty: 12,
  },
  AT: {
    pattern: /impressum/i,
    label: "Link para Impressum não identificado no HTML",
    penalty: 12,
  },
  CH: {
    pattern: /impressum|mentions\s+l[ée]gales|note\s+legali/i,
    label: "Aviso legal não identificado no HTML",
    penalty: 8,
  },
  IT: {
    pattern: /partita\s*i\.?\s*v\.?\s*a|\bp\.?\s?iva\b/i,
    label: "Partita IVA não identificada no HTML",
    penalty: 10,
  },
  ES: {
    pattern: /aviso\s+legal/i,
    label: "Link para Aviso legal não identificado no HTML",
    penalty: 8,
  },
  FR: {
    pattern: /mentions\s+l[ée]gales/i,
    label: "Link para Mentions légales não identificado no HTML",
    penalty: 10,
  },
  NL: {
    pattern: /\bkvk\b|kamer\s+van\s+koophandel/i,
    label: "Número KvK não identificado no HTML",
    penalty: 8,
  },
  BE: {
    pattern:
      /\b(?:bce|kbo)\b|ondernemingsnummer|num[ée]ro\s+d['’]entreprise|\bBE\s?0?\d{3}[.\s]?\d{3}[.\s]?\d{3}\b/i,
    label: "Número de empresa (BCE/KBO) não identificado no HTML",
    penalty: 8,
  },
  LU: {
    pattern: /\brcs\b|registre\s+de\s+commerce/i,
    label: "Número RCS não identificado no HTML",
    penalty: 6,
  },
  GB: {
    pattern:
      /company\s+(?:number|no\.?|registration)|registered\s+in\s+(?:england|scotland|wales|northern\s+ireland)/i,
    label: "Número de empresa não identificado no HTML",
    penalty: 4,
  },
  IE: {
    pattern: /\bcro\b|company\s+(?:number|no\.?)|registered\s+in\s+ireland/i,
    label: "Número de empresa (CRO) não identificado no HTML",
    penalty: 4,
  },
};

const SITE_BUILDERS: Array<[RegExp, string]> = [
  [/static\.wixstatic\.com|_wixCssImports|static\.parastorage\.com/i, "Wix"],
  [/jimdo(?:cdn|free|site)?\.com|\bjimdo\b/i, "Jimdo"],
  [/weebly\.com|editmysite\.com/i, "Weebly"],
  [/img1\.wsimg\.com/i, "GoDaddy"],
  [/sites\.google\.com|gstatic\.com\/atari/i, "Google Sites"],
  [/webnode\.(?:com|pt|es|it|fr|de)/i, "Webnode"],
  [/site123\.(?:com|me)/i, "SITE123"],
];

const PRIVACY_PATTERN =
  /privacidade|privacidad|privacy|datenschutz|confidentialit[ée]|vie\s+priv[ée]e|privacybeleid|privacyverklaring|riservatezza|rgpd|gdpr|dsgvo|lgpd/i;
const TRACKING_PATTERN =
  /googletagmanager\.com|google-analytics\.com|\bgtag\(|connect\.facebook\.net|\bfbq\(|static\.hotjar\.com|clarity\.ms/i;
const CONSENT_PATTERN =
  /cookiebot|cookieyes|onetrust|iubenda|complianz|cookie-?law|cookieconsent|cookie-?notice|cookie-?banner|termly|usercentrics|klaro|axeptio|tarteaucitron|borlabs|cookie-?script|consentmanager|didomi|cmplz|real-cookie-banner|moove_gdpr|gdpr-cookie/i;

function errorCode(error: unknown) {
  const value = error as
    | { name?: string; code?: string; cause?: { code?: string; name?: string } }
    | undefined;
  return (
    value?.cause?.code || value?.code || value?.cause?.name || value?.name || ""
  );
}

function unreachable(label: string, responseMs?: number): SiteCheck {
  return {
    status: "unreachable",
    health: 5,
    issues: [{ code: "unreachable", label }],
    responseMs,
  };
}

/** Avalia a qualidade do site a partir do HTML da página inicial. Cada problema reduz a nota (100 = sem problemas). */
export function assessSiteQuality(
  html: string,
  finalUrl: URL,
  responseMs: number,
  countryCode = "",
): SiteCheck {
  const country = countryCode.toUpperCase();
  const gdpr = GDPR_COUNTRIES.has(country);
  const issues: SiteIssue[] = [];
  let penalty = 0;
  const add = (code: string, label: string, points: number) => {
    issues.push({ code, label });
    penalty += points;
  };

  if (finalUrl.protocol !== "https:")
    add("no-https", 'Sem HTTPS (o navegador mostra "Não seguro")', 25);
  if (!/<meta[^>]+name\s*=\s*["']?viewport/i.test(html))
    add(
      "no-mobile",
      "Meta viewport não encontrada; conferir apresentação no celular",
      10,
    );
  if (responseMs > 2500)
    add(
      "slow",
      `Resposta inicial de ${(responseMs / 1000).toFixed(1).replace(".", ",")} s nesta verificação`,
      10,
    );

  const currentYear = new Date().getUTCFullYear();
  const years = [
    ...html.matchAll(
      /(?:©|&copy;|&#169;|&#xa9;|copyright)[^<\d]{0,40}(?:(?:19|20)\d{2}\s*[-–—]\s*)?((?:19|20)\d{2})/gi,
    ),
  ]
    .map((match) => Number(match[1]))
    .filter((year) => year <= currentYear);
  const copyrightYear = years.length ? Math.max(...years) : undefined;
  if (copyrightYear && copyrightYear <= currentYear - 3)
    add(
      "old-copyright",
      `Copyright de ${copyrightYear}; confirmar atualização do conteúdo`,
      2,
    );

  const outdated: string[] = [];
  const wordpress = html.match(
    /<meta[^>]+content\s*=\s*["']WordPress\s+(\d+)\.(\d+)/i,
  );
  if (wordpress && Number(wordpress[1]) < 6)
    outdated.push(`WordPress ${wordpress[1]}.${wordpress[2]}`);
  const jquery = html.match(
    /jquery(?:\.min)?[-.]?v?(\d)\.(\d+)(?:\.\d+)?(?:\.min)?\.js|jquery[^"'\s]*?ver=(\d)\.(\d+)/i,
  );
  const jqueryMajor = jquery ? Number(jquery[1] ?? jquery[3]) : undefined;
  if (jqueryMajor !== undefined && jqueryMajor < 3)
    outdated.push(`jQuery ${jqueryMajor}.x`);
  if (/\.swf\b|shockwave-flash/i.test(html)) outdated.push("Flash");
  if (/<frameset/i.test(html)) outdated.push("frames");
  if ((html.match(/<font\b/gi) ?? []).length >= 3)
    outdated.push("HTML antigo (<font>)");
  if (outdated.length)
    add(
      "outdated-tech",
      `Tecnologia desatualizada: ${outdated.join(", ")}`,
      Math.min(20, 10 * outdated.length),
    );

  const builder = SITE_BUILDERS.find(([pattern]) => pattern.test(html))?.[1];
  if (builder)
    add(
      "builder",
      `Construtor identificado (${builder}); não indica defeito`,
      0,
    );
  if (
    /(?:^|\.)(?:wixsite\.com|wordpress\.com|blogspot\.com|webnode\.page|weebly\.com|jimdofree\.com|jimdosite\.com|site123\.me|godaddysites\.com|business\.site|negocio\.site)$/i.test(
      finalUrl.hostname,
    )
  ) {
    add("free-domain", "Usa endereço gratuito, sem domínio próprio", 10);
  }

  if (!/<title[^>]*>\s*[^<\s][^<]*<\/title>/i.test(html))
    add("no-title", "Título não identificado no HTML inicial", 5);
  if (
    !/<meta\b(?=[^>]*name\s*=\s*["']?description)(?=[^>]*content\s*=\s*["'][^"']{10,})[^>]*>/i.test(
      html,
    )
  ) {
    add("no-description", "Descrição não identificada no HTML inicial", 5);
  }

  if (!PRIVACY_PATTERN.test(html))
    add(
      "no-privacy",
      "Política de privacidade não identificada no HTML inicial",
      2,
    );
  if (gdpr && TRACKING_PATTERN.test(html) && !CONSENT_PATTERN.test(html)) {
    add(
      "tracking-no-consent",
      "Sinais de rastreamento sem aviso identificado no HTML; revisar consentimento",
      3,
    );
  }
  if (gdpr && /fonts\.googleapis\.com/i.test(html))
    add(
      "google-fonts",
      "Fontes carregadas do Google; contexto de privacidade requer revisão",
      0,
    );

  const legal = LEGAL_NOTICE[country];
  if (legal && !legal.pattern.test(html))
    add("no-legal-notice", legal.label, 2);

  return {
    status: "ok",
    health: Math.max(0, 100 - penalty),
    issues,
    responseMs,
  };
}

/** Repete uma vez quando a falha parece passageira (tempo esgotado ou ligação caiu). Recusas do site são respeitadas. */
export async function inspectWebsite(
  url?: string,
  countryCode?: string,
): Promise<WebsiteSignals> {
  if (!url) return {};
  const first = await inspectWebsiteOnce(url, countryCode);
  const transient = first.site?.issues.some(
    (issue) =>
      issue.code === "unreachable" &&
      /não respondeu|erro de ligação|possível conectar/.test(issue.label),
  );
  if (!transient) return first;
  const second = await inspectWebsiteOnce(url, countryCode);
  return second.site?.status === "ok" ? second : first;
}

async function inspectWebsiteOnce(
  url: string,
  countryCode?: string,
): Promise<WebsiteSignals> {
  const startedAt = Date.now();
  try {
    const result = await fetchPublicWebsite(url);
    const responseMs = Date.now() - startedAt;
    if (!result)
      return {
        site: {
          status: "unknown",
          issues: [],
          responseMs,
          note: "Redirecionamentos demais ao abrir o site",
        },
      };
    const { response, url: finalUrl } = result;

    if (!response.ok) {
      // 401/403/429 costumam ser proteção contra robôs: o site existe, só não deixou analisar.
      if ([401, 403, 406, 429].includes(response.status)) {
        return {
          site: {
            status: "unknown",
            issues: [],
            responseMs,
            note: `O site recusou a análise automática (erro ${response.status}). Abra o site para ver Instagram e WhatsApp.`,
          },
        };
      }
      return {
        site: unreachable(
          `Site respondeu com erro ${response.status} nesta verificação`,
          responseMs,
        ),
      };
    }

    const contentType =
      response.headers.get("content-type")?.toLowerCase() ?? "";
    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      return {
        site: {
          status: "unknown",
          issues: [],
          responseMs,
          note: "O endereço não abre uma página (não é HTML)",
        },
      };
    }

    const html = await readLimitedText(response, 650_000);
    const signals = extractContactSignals(html, finalUrl.hostname, countryCode);

    // Muitos sites só mostram WhatsApp e e-mail na página de contacto: lê essa página quando falta algo.
    if (!signals.whatsapp || !signals.email || !signals.instagram) {
      const contactUrl = findContactPage(html, finalUrl);
      if (contactUrl) {
        try {
          const contact = await fetchPublicWebsite(contactUrl.toString());
          if (contact?.response.ok) {
            const extra = extractContactSignals(
              await readLimitedText(contact.response, 400_000),
              finalUrl.hostname,
              countryCode,
            );
            signals.instagram ??= extra.instagram;
            signals.whatsapp ??= extra.whatsapp;
            signals.email ??= extra.email;
            signals.whatsappWidget = signals.whatsapp
              ? undefined
              : signals.whatsappWidget || extra.whatsappWidget;
          }
        } catch {}
      }
    }

    return {
      ...signals,
      checked: true,
      site: assessSiteQuality(html, finalUrl, responseMs, countryCode),
    };
  } catch (error) {
    const responseMs = Date.now() - startedAt;
    const code = errorCode(error);
    const message = error instanceof Error ? error.message : "";
    // Endereços internos ou protocolos estranhos: não é um defeito do site, só não analisamos.
    if (message.startsWith("UNSAFE_WEBSITE"))
      return {
        site: {
          status: "unknown",
          issues: [],
          responseMs,
          note: "Endereço interno ou inválido",
        },
      };
    if (code === "ENOTFOUND" || code === "EAI_AGAIN")
      return {
        site: unreachable(
          "Domínio não respondeu à consulta DNS nesta verificação",
          responseMs,
        ),
      };
    if (
      code === "TimeoutError" ||
      code === "AbortError" ||
      code === "UND_ERR_CONNECT_TIMEOUT"
    ) {
      return {
        site: unreachable(
          `Site não respondeu em ${FETCH_TIMEOUT_MS / 1000} s (muito lento ou fora do ar)`,
          responseMs,
        ),
      };
    }
    if (/CERT|SSL|TLS/i.test(code))
      return {
        site: unreachable(
          "Falha de certificado na verificação automática; conferir no navegador",
          responseMs,
        ),
      };
    return {
      site: unreachable(
        "Não foi possível conectar ao site nesta verificação",
        responseMs,
      ),
    };
  }
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, Math.max(1, items.length)) },
      () => worker(),
    ),
  );
  return results;
}
