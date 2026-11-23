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
};

export type WebsiteSignals = {
  instagram?: string;
  whatsapp?: string;
  email?: string;
  site?: SiteCheck;
};

function cleanInstagram(url: string) {
  try {
    const parsed = new URL(url);
    const handle = parsed.pathname.split("/").filter(Boolean)[0];
    return handle ? `@${handle}` : url;
  } catch {
    return url;
  }
}

function cleanWhatsapp(url: string) {
  const digits = url.match(/(?:wa\.me\/|phone=)(\d{10,15})/i)?.[1];
  return digits ? `+${digits}` : url;
}

function isPrivateIpv4(address: string) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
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
  if (normalized.startsWith("::ffff:") || normalized.startsWith("64:ff9b:")) return true;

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
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("UNSAFE_WEBSITE_PROTOCOL");
  if (parsed.username || parsed.password) throw new Error("UNSAFE_WEBSITE_CREDENTIALS");

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error("UNSAFE_WEBSITE_HOST");
  }

  const directIp = isIP(hostname);
  if (directIp) {
    if (isPrivateIp(hostname)) throw new Error("UNSAFE_WEBSITE_IP");
    return parsed;
  }

  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateIp(address))) throw new Error("UNSAFE_WEBSITE_DNS");
  return parsed;
}

const FETCH_TIMEOUT_MS = 4000;

async function fetchPublicWebsite(value: string) {
  let current = await validatePublicHttpUrl(value);

  for (let redirect = 0; redirect <= 3; redirect += 1) {
    const response = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; Prospect/0.5; +https://localhost)",
        Accept: "text/html,application/xhtml+xml",
      },
      cache: "no-store",
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || redirect === 3) return null;
      current = await validatePublicHttpUrl(new URL(location, current).toString());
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

/** Países onde o RGPD (ou equivalente) exige política de privacidade e consentimento de cookies. */
const GDPR_COUNTRIES = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL",
  "PL", "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO", "GB", "CH",
]);

/** Informação legal que cada país exige no site. Procurada no HTML da página inicial (normalmente no rodapé). */
const LEGAL_NOTICE: Record<string, { pattern: RegExp; label: string; penalty: number }> = {
  PT: { pattern: /livroreclamacoes|livro\s+de\s+reclama/i, label: "Sem link para o Livro de Reclamações (obrigatório em Portugal)", penalty: 10 },
  DE: { pattern: /impressum/i, label: "Sem Impressum (obrigatório na Alemanha)", penalty: 12 },
  AT: { pattern: /impressum/i, label: "Sem Impressum (obrigatório na Áustria)", penalty: 12 },
  CH: { pattern: /impressum|mentions\s+l[ée]gales|note\s+legali/i, label: "Sem Impressum ou aviso legal", penalty: 8 },
  IT: { pattern: /partita\s*i\.?\s*v\.?\s*a|\bp\.?\s?iva\b/i, label: "Sem Partita IVA visível (obrigatória na Itália)", penalty: 10 },
  ES: { pattern: /aviso\s+legal/i, label: "Sem página de Aviso legal (obrigatória na Espanha)", penalty: 8 },
  FR: { pattern: /mentions\s+l[ée]gales/i, label: "Sem Mentions légales (obrigatórias na França)", penalty: 10 },
  NL: { pattern: /\bkvk\b|kamer\s+van\s+koophandel/i, label: "Sem número KvK visível (obrigatório na Holanda)", penalty: 8 },
  BE: { pattern: /\b(?:bce|kbo)\b|ondernemingsnummer|num[ée]ro\s+d['’]entreprise|\bBE\s?0?\d{3}[.\s]?\d{3}[.\s]?\d{3}\b/i, label: "Sem número de empresa (BCE/KBO) visível", penalty: 8 },
  LU: { pattern: /\brcs\b|registre\s+de\s+commerce/i, label: "Sem número RCS visível", penalty: 6 },
  GB: { pattern: /company\s+(?:number|no\.?|registration)|registered\s+in\s+(?:england|scotland|wales|northern\s+ireland)/i, label: "Sem número de empresa visível (obrigatório para Ltd)", penalty: 4 },
  IE: { pattern: /\bcro\b|company\s+(?:number|no\.?)|registered\s+in\s+ireland/i, label: "Sem número de empresa (CRO) visível", penalty: 4 },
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

const PRIVACY_PATTERN = /privacidade|privacidad|privacy|datenschutz|confidentialit[ée]|vie\s+priv[ée]e|privacybeleid|privacyverklaring|riservatezza|rgpd|gdpr|dsgvo|lgpd/i;
const TRACKING_PATTERN = /googletagmanager\.com|google-analytics\.com|\bgtag\(|connect\.facebook\.net|\bfbq\(|static\.hotjar\.com|clarity\.ms/i;
const CONSENT_PATTERN = /cookiebot|cookieyes|onetrust|iubenda|complianz|cookie-?law|cookieconsent|cookie-?notice|cookie-?banner|termly|usercentrics|klaro|axeptio|tarteaucitron|borlabs|cookie-?script|consentmanager|didomi|cmplz|real-cookie-banner|moove_gdpr|gdpr-cookie/i;

function errorCode(error: unknown) {
  const value = error as { name?: string; code?: string; cause?: { code?: string; name?: string } } | undefined;
  return value?.cause?.code || value?.code || value?.cause?.name || value?.name || "";
}

function unreachable(label: string, responseMs?: number): SiteCheck {
  return { status: "unreachable", health: 5, issues: [{ code: "unreachable", label }], responseMs };
}

/** Avalia a qualidade do site a partir do HTML da página inicial. Cada problema reduz a nota (100 = sem problemas). */
export function assessSiteQuality(html: string, finalUrl: URL, responseMs: number, countryCode = ""): SiteCheck {
  const country = countryCode.toUpperCase();
  const gdpr = GDPR_COUNTRIES.has(country);
  const issues: SiteIssue[] = [];
  let penalty = 0;
  const add = (code: string, label: string, points: number) => {
    issues.push({ code, label });
    penalty += points;
  };

  if (finalUrl.protocol !== "https:") add("no-https", "Sem HTTPS (o navegador mostra \"Não seguro\")", 25);
  if (!/<meta[^>]+name\s*=\s*["']?viewport/i.test(html)) add("no-mobile", "Sem versão para celular", 30);
  if (responseMs > 2500) add("slow", `Lento: demorou ${(responseMs / 1000).toFixed(1).replace(".", ",")} s para responder`, 10);

  const currentYear = new Date().getUTCFullYear();
  const years = [...html.matchAll(/(?:©|&copy;|&#169;|&#xa9;|copyright)[^<\d]{0,40}(?:(?:19|20)\d{2}\s*[-–—]\s*)?((?:19|20)\d{2})/gi)]
    .map((match) => Number(match[1]))
    .filter((year) => year <= currentYear);
  const copyrightYear = years.length ? Math.max(...years) : undefined;
  if (copyrightYear && copyrightYear <= currentYear - 3) add("old-copyright", `Rodapé com copyright de ${copyrightYear} (site parado)`, 15);

  const outdated: string[] = [];
  const wordpress = html.match(/<meta[^>]+content\s*=\s*["']WordPress\s+(\d+)\.(\d+)/i);
  if (wordpress && Number(wordpress[1]) < 6) outdated.push(`WordPress ${wordpress[1]}.${wordpress[2]}`);
  const jquery = html.match(/jquery(?:\.min)?[-.]?v?(\d)\.(\d+)(?:\.\d+)?(?:\.min)?\.js|jquery[^"'\s]*?ver=(\d)\.(\d+)/i);
  const jqueryMajor = jquery ? Number(jquery[1] ?? jquery[3]) : undefined;
  if (jqueryMajor !== undefined && jqueryMajor < 3) outdated.push(`jQuery ${jqueryMajor}.x`);
  if (/\.swf\b|shockwave-flash/i.test(html)) outdated.push("Flash");
  if (/<frameset/i.test(html)) outdated.push("frames");
  if ((html.match(/<font\b/gi) ?? []).length >= 3) outdated.push("HTML antigo (<font>)");
  if (outdated.length) add("outdated-tech", `Tecnologia desatualizada: ${outdated.join(", ")}`, Math.min(20, 10 * outdated.length));

  const builder = SITE_BUILDERS.find(([pattern]) => pattern.test(html))?.[1];
  if (builder) add("builder", `Feito em construtor (${builder})`, 6);

  if (!/<title[^>]*>\s*[^<\s][^<]*<\/title>/i.test(html)) add("no-title", "Página sem título (prejudica o Google)", 5);
  if (!/<meta\b(?=[^>]*name\s*=\s*["']?description)(?=[^>]*content\s*=\s*["'][^"']{10,})[^>]*>/i.test(html)) {
    add("no-description", "Sem descrição para o Google (SEO)", 5);
  }

  if (!PRIVACY_PATTERN.test(html)) add("no-privacy", gdpr ? "Sem política de privacidade (obrigatória pelo RGPD)" : "Sem política de privacidade", gdpr ? 15 : 8);
  if (gdpr && TRACKING_PATTERN.test(html) && !CONSENT_PATTERN.test(html)) {
    add("tracking-no-consent", "Usa rastreamento (Google/Meta) sem aviso de cookies", 12);
  }
  if (gdpr && /fonts\.googleapis\.com/i.test(html)) add("google-fonts", "Carrega fontes direto do Google (risco RGPD)", 4);

  const legal = LEGAL_NOTICE[country];
  if (legal && !legal.pattern.test(html)) add("no-legal-notice", legal.label, legal.penalty);

  return { status: "ok", health: Math.max(0, 100 - penalty), issues, responseMs };
}

export async function inspectWebsite(url?: string, countryCode?: string): Promise<WebsiteSignals> {
  if (!url) return {};

  const startedAt = Date.now();
  try {
    const result = await fetchPublicWebsite(url);
    const responseMs = Date.now() - startedAt;
    if (!result) return { site: { status: "unknown", issues: [], responseMs } };
    const { response, url: finalUrl } = result;

    if (!response.ok) {
      // 401/403/429 costumam ser proteção contra robôs: o site existe, só não deixou analisar.
      if ([401, 403, 406, 429].includes(response.status)) return { site: { status: "unknown", issues: [], responseMs } };
      return { site: unreachable(`Site responde com erro ${response.status}`, responseMs) };
    }

    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
      return { site: { status: "unknown", issues: [], responseMs } };
    }

    const html = await readLimitedText(response, 650_000);
    const instagramUrl = html.match(/https?:\/\/(?:www\.)?instagram\.com\/[A-Za-z0-9._-]+/i)?.[0];
    const whatsappUrl = html.match(/https?:\/\/(?:wa\.me\/\d{10,15}|(?:api\.)?whatsapp\.com\/[^"'\s<>]+)/i)?.[0];
    const mailto = html.match(/mailto:([^?"'\s<>]+)/i)?.[1];

    return {
      instagram: instagramUrl ? cleanInstagram(instagramUrl) : undefined,
      whatsapp: whatsappUrl ? cleanWhatsapp(whatsappUrl) : undefined,
      email: mailto,
      site: assessSiteQuality(html, finalUrl, responseMs, countryCode),
    };
  } catch (error) {
    const responseMs = Date.now() - startedAt;
    const code = errorCode(error);
    const message = error instanceof Error ? error.message : "";
    // Endereços internos ou protocolos estranhos: não é um defeito do site, só não analisamos.
    if (message.startsWith("UNSAFE_WEBSITE")) return { site: { status: "unknown", issues: [], responseMs } };
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return { site: unreachable("Domínio não responde (site fora do ar ou domínio expirado)", responseMs) };
    if (code === "TimeoutError" || code === "AbortError" || code === "UND_ERR_CONNECT_TIMEOUT") {
      return { site: unreachable(`Site não respondeu em ${FETCH_TIMEOUT_MS / 1000} s (muito lento ou fora do ar)`, responseMs) };
    }
    if (/CERT|SSL|TLS/i.test(code)) return { site: unreachable("Certificado de segurança inválido (o navegador mostra aviso)", responseMs) };
    return { site: unreachable("Site com erro de ligação (servidor recusou ou caiu)", responseMs) };
  }
}

export async function mapWithConcurrency<T, R>(items: T[], concurrency: number, mapper: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, () => worker()));
  return results;
}
