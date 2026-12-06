import type { Company } from "@/data/companies";
import { extractContactSignals, inspectWebsite, mapWithConcurrency, type WebsiteSignals } from "@/lib/website-signals";
import { languageForCountry, localCountryName, locationConnector } from "@/lib/country-language";

const GOOGLE_TEXT_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
const MAX_RESULTS = 60;
const GOOGLE_MAX_ATTEMPTS = 4;
const GOOGLE_RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

type AddressComponent = {
  longText?: string;
  shortText?: string;
  types?: string[];
};

type GooglePlace = {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  nationalPhoneNumber?: string;
  internationalPhoneNumber?: string;
  websiteUri?: string;
  googleMapsUri?: string;
  businessStatus?: string;
  types?: string[];
  primaryTypeDisplayName?: { text?: string };
  location?: { latitude?: number; longitude?: number };
  addressComponents?: AddressComponent[];
  rating?: number;
  userRatingCount?: number;
  viewport?: { low?: Partial<LatLng>; high?: Partial<LatLng> };
};

type LatLng = { latitude: number; longitude: number };
type Viewport = { low: LatLng; high: LatLng };

type GoogleTextSearchResponse = {
  places?: GooglePlace[];
  nextPageToken?: string;
};

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "E") + (parts[1]?.[0] ?? parts[0]?.[1] ?? "M")).toUpperCase();
}

function component(place: GooglePlace, ...types: string[]) {
  return place.addressComponents?.find((item) => item.types?.some((type) => types.includes(type)));
}

function placeLocation(place: GooglePlace) {
  const countryComponent = component(place, "country");
  const stateComponent = component(place, "administrative_area_level_1", "administrative_area_level_2");
  const cityComponent = component(place, "locality", "postal_town", "administrative_area_level_2", "administrative_area_level_3");
  const neighborhoodComponent = component(place, "neighborhood", "sublocality_level_1", "sublocality", "sublocality_level_2", "sublocality_level_3");

  return {
    country: countryComponent?.longText || "—",
    countryCode: countryComponent?.shortText?.toUpperCase() || "",
    state: stateComponent?.longText || stateComponent?.shortText || "—",
    stateCode: stateComponent?.shortText || "",
    city: cityComponent?.longText || "—",
    neighborhood: neighborhoodComponent?.longText || "—",
  };
}

/** Redes sociais, páginas de links e plataformas de marcação não contam como site próprio. */
const NOT_OWNED_WEBSITE = /(?:^|\.)(?:instagram\.com|instagr\.am|facebook\.com|fb\.com|fb\.me|m\.me|wa\.me|wa\.link|whatsapp\.com|tiktok\.com|linkedin\.com|youtube\.com|youtu\.be|twitter\.com|x\.com|t\.me|pinterest\.com|linktr\.ee|beacons\.ai|bio\.link|linkin\.bio|lnk\.bio|taplink\.(?:cc|at|ws)|msha\.ke|campsite\.bio|linkbio\.co|booksy\.com|fresha\.com|treatwell\.[a-z.]+|doctoralia\.[a-z.]+|google\.com|g\.page|goo\.gl|maps\.app\.goo\.gl)$/i;
const LINK_IN_BIO = /(?:^|\.)(?:linktr\.ee|beacons\.ai|bio\.link|linkin\.bio|lnk\.bio|taplink\.(?:cc|at|ws)|msha\.ke|campsite\.bio|linkbio\.co)$/i;

function hostOf(url?: string) {
  if (!url) return "";
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isOwnedWebsite(url?: string) {
  const host = hostOf(url);
  return Boolean(host) && !NOT_OWNED_WEBSITE.test(host);
}

/**
 * Telemóvel no formato internacional costuma ter WhatsApp, mesmo sem link no site.
 * Regra por indicativo do país (primeiros dígitos do número nacional).
 */
const MOBILE_PREFIX: Record<string, RegExp> = {
  "55": /^\d{2}9\d{8}$/, // Brasil: DDD + 9 + 8 dígitos
  "351": /^9[1236]\d{7}$/,
  "34": /^[67]\d{8}$/,
  "39": /^3\d{8,9}$/,
  "33": /^[67]\d{8}$/,
  "49": /^1[5-7]\d{8,9}$/,
  "44": /^7\d{9}$/,
  "353": /^8[3-9]\d{7}$/,
  "31": /^6\d{8}$/,
  "32": /^4[5-9]\d{7}$/,
  "352": /^6\d{8}$/,
  "41": /^7[5-9]\d{7}$/,
  "43": /^6\d{8,12}$/,
};

function mobileWhatsapp(international?: string) {
  if (!international?.trim().startsWith("+")) return undefined;
  const digits = international.replace(/\D/g, "");
  for (const code of Object.keys(MOBILE_PREFIX).sort((a, b) => b.length - a.length)) {
    if (digits.startsWith(code) && MOBILE_PREFIX[code].test(digits.slice(code.length))) return `+${digits}`;
  }
  return undefined;
}

/** No Brasil muitas empresas usam o WhatsApp Business no telefone fixo: DDD + 8 dígitos começando por 2 a 5. */
function brazilLandline(international?: string) {
  const digits = international?.replace(/\D/g, "") ?? "";
  return /^55[1-9]{2}[2-5]\d{7}$/.test(digits) ? `+${digits}` : undefined;
}

type LikelyWhatsapp = { phone: string; kind: NonNullable<Company["whatsappLikelyKind"]> };

/** WhatsApp provável, do mais forte ao mais fraco: botão no site, celular, fixo no Brasil. */
function likelyWhatsapp(international: string | undefined, signals: WebsiteSignals): LikelyWhatsapp | undefined {
  if (signals.whatsapp) return undefined;
  const phone = international?.trim().startsWith("+") ? `+${international.replace(/\D/g, "")}` : undefined;
  if (signals.whatsappWidget && phone) return { phone, kind: "widget" };
  const mobile = mobileWhatsapp(international);
  if (mobile) return { phone: mobile, kind: "mobile" };
  const landline = brazilLandline(international);
  if (landline) return { phone: landline, kind: "landline" };
  return undefined;
}

function opportunityScore(place: GooglePlace, signals: WebsiteSignals) {
  const phone = Boolean(place.nationalPhoneNumber || place.internationalPhoneNumber);
  const website = isOwnedWebsite(place.websiteUri);
  let score = 20;

  // Potencial mede a oportunidade de melhoria digital. Canais de contato
  // aumentam a viabilidade da abordagem, mas não transformam maturidade em necessidade.
  if (!website) score += 35;
  else if (signals.site?.status === "unreachable") score += 32;
  else if (typeof signals.site?.health === "number") {
    // Site fraco é quase tão bom quanto não ter site: o cliente já entende o valor e o resultado é ruim.
    if (signals.site.health < 50) score += 28;
    else if (signals.site.health < 70) score += 18;
    else if (signals.site.health < 85) score += 8;
  }
  // Só conta como oportunidade o que foi verificado: sem site lido, "não achou" não quer dizer "não tem".
  if (!signals.instagram && signals.checked) score += 12;
  if (!signals.whatsapp && signals.checked) score += 8;
  if (!signals.email) score += 8;
  if (phone) score += 8;
  if (signals.whatsapp) score += 6;
  if (signals.email) score += 4;
  if (signals.instagram) score += 2;
  if (place.businessStatus === "OPERATIONAL") score += 4;
  if ((place.userRatingCount ?? 0) >= 10) score += 2;
  if ((place.rating ?? 0) >= 4.2) score += 1;

  const hasDirectContact = phone || Boolean(signals.whatsapp || signals.email || signals.instagram);
  if (!hasDirectContact) score -= 25;
  return Math.max(0, Math.min(99, score));
}

function scoreLabel(score: number): Company["status"] {
  if (score >= 80) return "Alto potencial";
  if (score >= 60) return "Médio potencial";
  return "Baixo potencial";
}

function contactabilityScore(place: GooglePlace, signals: WebsiteSignals) {
  let score = 0;
  if (place.nationalPhoneNumber || place.internationalPhoneNumber) score += 30;
  const likely = likelyWhatsapp(place.internationalPhoneNumber, signals);
  if (signals.whatsapp) score += 30;
  else if (likely?.kind === "widget") score += 25;
  else if (likely?.kind === "mobile") score += 20;
  else if (likely?.kind === "landline") score += 10;
  if (signals.email) score += 25;
  if (signals.instagram) score += 15;
  return Math.min(100, score);
}

function contactabilityLabel(score: number): NonNullable<Company["contactStatus"]> {
  if (score >= 60) return "Contato fácil";
  if (score >= 30) return "Contato moderado";
  return "Contato limitado";
}

function readableType(place: GooglePlace, fallback: string) {
  if (place.primaryTypeDisplayName?.text) return place.primaryTypeDisplayName.text;
  if (!place.types?.length) return fallback || "Empresa local";
  const type = place.types.find((item) => item !== "establishment" && item !== "point_of_interest") ?? place.types[0];
  return type.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

const PLACE_FIELDS = [
        "places.id",
        "places.displayName.text",
        "places.formattedAddress",
        "places.addressComponents",
        "places.nationalPhoneNumber",
        "places.internationalPhoneNumber",
        "places.websiteUri",
        "places.googleMapsUri",
        "places.businessStatus",
        "places.types",
        "places.primaryTypeDisplayName.text",
        "places.location",
        "places.rating",
        "places.userRatingCount",
        "nextPageToken",
      ].join(",");

function wait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function retryDelay(response: Response, attempt: number) {
  const retryAfter = response.headers.get("retry-after");
  const seconds = retryAfter ? Number(retryAfter) : Number.NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(10_000, seconds * 1000);
  // Espera progressiva com pequena variação para que chamadas paralelas não
  // sejam repetidas todas no mesmo instante.
  return Math.min(8_000, 750 * 2 ** attempt) + Math.floor(Math.random() * 300);
}

async function requestPage(apiKey: string, body: Record<string, unknown>, fieldMask = PLACE_FIELDS): Promise<GoogleTextSearchResponse> {
  for (let attempt = 0; attempt < GOOGLE_MAX_ATTEMPTS; attempt += 1) {
    const response = await fetch(GOOGLE_TEXT_SEARCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": fieldMask,
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });

    if (response.ok) return response.json() as Promise<GoogleTextSearchResponse>;

    const errorText = await response.text();
    const canRetry = GOOGLE_RETRYABLE_STATUS.has(response.status) && attempt + 1 < GOOGLE_MAX_ATTEMPTS;
    if (!canRetry) throw new Error(`GOOGLE_PLACES_${response.status}:${errorText.slice(0, 450)}`);
    await wait(retryDelay(response, attempt));
  }

  throw new Error("GOOGLE_PLACES_RETRY_EXHAUSTED");
}

type BuildContext = { query: string; countryCode: string; countryName: string; region?: string; city?: string };

/** Lê o site de cada empresa e monta o registro final com notas e motivos. */
async function buildCompanies(places: GooglePlace[], { query, countryCode, countryName, region, city }: BuildContext, concurrency = 8): Promise<Company[]> {
  const enriched = await mapWithConcurrency(places, concurrency, async (place) => {
    // O próprio link do Google pode ser o Instagram ou o WhatsApp da empresa.
    const fromLink: WebsiteSignals = place.websiteUri && !isOwnedWebsite(place.websiteUri) ? extractContactSignals(place.websiteUri, undefined, countryCode) : {};
    const inspectable = isOwnedWebsite(place.websiteUri) || LINK_IN_BIO.test(hostOf(place.websiteUri));
    const fromPage: WebsiteSignals = inspectable ? await inspectWebsite(place.websiteUri, countryCode) : {};
    const signals: WebsiteSignals = {
      ...fromPage,
      instagram: fromPage.instagram ?? fromLink.instagram,
      whatsapp: fromPage.whatsapp ?? fromLink.whatsapp,
      email: fromPage.email ?? fromLink.email,
      whatsappWidget: fromPage.whatsapp || fromLink.whatsapp ? undefined : fromPage.whatsappWidget,
    };
    return { place, signals };
  });

  return enriched.map(({ place, signals }, index) => {
    const name = place.displayName?.text?.trim() || `Empresa ${index + 1}`;
    const actual = placeLocation(place);
    const score = opportunityScore(place, signals);
    const contactScore = contactabilityScore(place, signals);
    const ownedWebsite = isOwnedWebsite(place.websiteUri);
    const site = ownedWebsite ? signals.site : undefined;
    const likely = likelyWhatsapp(place.internationalPhoneNumber, signals);
    const instagramChecked = Boolean(signals.instagram || signals.checked);
    const whatsappChecked = Boolean(signals.whatsapp || signals.checked);
    const likelyReason = {
      widget: "Site tem botão de WhatsApp (confirme se é o mesmo número do Google)",
      mobile: "Telefone é celular (provável WhatsApp)",
      landline: "Telefone fixo (pode ter WhatsApp Business)",
    } as const;
    const reasons = [
      !ownedWebsite ? "Sem website próprio" : undefined,
      site?.status === "ok" && typeof site.health === "number" && site.health < 70 ? `Site fraco: nota ${site.health}/100` : undefined,
      ...(site?.issues ?? []).map((issue) => issue.label),
      !signals.instagram ? (instagramChecked ? "Instagram não encontrado no site" : "Instagram não verificado (sem site para analisar)") : undefined,
      !signals.whatsapp && likely ? likelyReason[likely.kind] : undefined,
      !signals.whatsapp && !likely ? (whatsappChecked ? "WhatsApp não encontrado no site" : "WhatsApp não verificado (sem site para analisar)") : undefined,
      !signals.email ? "E-mail não identificado" : undefined,
      place.nationalPhoneNumber || place.internationalPhoneNumber ? "Telefone público disponível" : undefined,
      place.businessStatus === "OPERATIONAL" ? "Estabelecimento marcado como operacional" : undefined,
      typeof place.rating === "number" ? `Avaliação ${place.rating.toFixed(1)} no Google` : undefined,
    ].filter(Boolean) as string[];

    return {
      id: `google:${place.id ?? `${name}-${index}`}`,
      placeId: place.id,
      initials: initials(name),
      name,
      legalName: "Não disponível nesta fonte",
      document: "Não disponível nesta fonte",
      niche: readableType(place, query),
      city: actual.city !== "—" ? actual.city : city || "—",
      state: actual.state !== "—" ? actual.state : region || "—",
      neighborhood: actual.neighborhood !== "—" ? actual.neighborhood : "—",
      country: actual.country !== "—" ? actual.country : countryName,
      countryCode: actual.countryCode || countryCode,
      address: place.formattedAddress || [city, region, countryName].filter(Boolean).join(" - ") || countryName,
      website: ownedWebsite ? place.websiteUri : undefined,
      instagram: signals.instagram,
      whatsapp: signals.whatsapp,
      whatsappLikely: likely?.phone,
      whatsappLikelyKind: likely?.kind,
      instagramChecked,
      whatsappChecked,
      phone: place.internationalPhoneNumber || place.nationalPhoneNumber,
      email: signals.email,
      score,
      status: scoreLabel(score),
      scoreVersion: 4,
      contactScore,
      contactStatus: contactabilityLabel(contactScore),
      updatedAt: "Agora",
      source: "Google Places · consulta ao vivo",
      reasons,
      latitude: place.location?.latitude,
      longitude: place.location?.longitude,
      rating: place.rating,
      reviewCount: place.userRatingCount,
      googleMapsUrl: place.googleMapsUri,
      websiteStatus: site?.status,
      websiteHealth: site?.health,
      websiteIssues: site?.issues,
      websiteNote: site?.note,
    } satisfies Company;
  });
}

export async function searchGooglePlaces({
  query,
  countryCode = "BR",
  countryName = "Brasil",
  region,
  city,
  limit = MAX_RESULTS,
}: {
  query: string;
  countryCode?: string;
  countryName?: string;
  region?: string;
  city?: string;
  limit?: number;
}): Promise<{ companies: Company[]; pagesFetched: number }> {
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey) throw new Error("GOOGLE_PLACES_API_KEY_NOT_CONFIGURED");

  // Busca no idioma do país: "pulizia divani a Milano, Lombardia, Italia" acha muito mais que a versão em português.
  const languageCode = languageForCountry(countryCode);
  const localCountry = localCountryName(countryCode, languageCode, countryName);
  const location = [city, region, localCountry].filter(Boolean).join(", ");
  const connector = locationConnector(languageCode);
  const textQuery = [query || "empresas", location].filter(Boolean).join(connector ? ` ${connector} ` : ", ");
  const target = Math.min(MAX_RESULTS, Math.max(1, limit));

  const commonBody = {
    textQuery,
    languageCode,
    regionCode: countryCode.toLowerCase(),
    pageSize: Math.min(20, target),
    includePureServiceAreaBusinesses: true,
  };

  const allPlaces: GooglePlace[] = [];
  let nextPageToken: string | undefined;
  let pagesFetched = 0;

  do {
    const payload = await requestPage(apiKey, { ...commonBody, ...(nextPageToken ? { pageToken: nextPageToken } : {}) });
    pagesFetched += 1;
    for (const place of payload.places ?? []) {
      // Google Text Search already receives the requested city, region and
      // country as part of textQuery, plus regionCode as a regional hint.
      // Do not post-filter address labels here: translations and administrative
      // levels differ across countries and can incorrectly remove valid places.
      if (place.id && allPlaces.some((item) => item.id === place.id)) continue;
      allPlaces.push(place);
      if (allPlaces.length >= target) break;
    }
    nextPageToken = payload.nextPageToken;
  } while (nextPageToken && allPlaces.length < target && pagesFetched < 3);

  const companies = await buildCompanies(allPlaces.slice(0, target), { query, countryCode, countryName, region, city });
  return { companies, pagesFetched };
}

export type SweepResult = {
  companies: Company[];
  /** Chamadas pagas feitas ao Google (cada página de até 20 resultados conta uma). */
  calls: number;
  cells: number;
  /** Partes da cidade que ainda tinham mais de 60 empresas mesmo depois de divididas. */
  saturatedCells: number;
  stoppedByBudget: boolean;
  stoppedByLimit: boolean;
  /** O Google recusou alguma página no meio: o resultado é parcial, mas o que já veio é mantido. */
  stoppedByError: boolean;
};

function validViewport(place?: GooglePlace): Viewport | undefined {
  const { low, high } = place?.viewport ?? {};
  if (typeof low?.latitude !== "number" || typeof low.longitude !== "number" || typeof high?.latitude !== "number" || typeof high.longitude !== "number") return undefined;
  return { low: { latitude: low.latitude, longitude: low.longitude }, high: { latitude: high.latitude, longitude: high.longitude } };
}

function splitViewport(area: Viewport, parts: number): Viewport[] {
  const latStep = (area.high.latitude - area.low.latitude) / parts;
  const lngStep = (area.high.longitude - area.low.longitude) / parts;
  const cells: Viewport[] = [];
  for (let row = 0; row < parts; row += 1) {
    for (let col = 0; col < parts; col += 1) {
      cells.push({
        low: { latitude: area.low.latitude + latStep * row, longitude: area.low.longitude + lngStep * col },
        high: { latitude: area.low.latitude + latStep * (row + 1), longitude: area.low.longitude + lngStep * (col + 1) },
      });
    }
  }
  return cells;
}

/**
 * Varredura completa: divide a cidade em partes e repete a busca em cada uma, com cada variação do nicho,
 * juntando tudo sem duplicar. Passa do limite de 60 resultados por busca do Google.
 * Cada página consultada é uma chamada paga; a varredura para ao chegar em `maxCalls`.
 */
export async function sweepGooglePlaces({
  queries,
  countryCode = "BR",
  countryName = "Brasil",
  region,
  city,
  maxCalls,
  maxCompanies = 300,
}: {
  queries: string[];
  countryCode?: string;
  countryName?: string;
  region?: string;
  city: string;
  maxCalls: number;
  maxCompanies?: number;
}): Promise<SweepResult> {
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey) throw new Error("GOOGLE_PLACES_API_KEY_NOT_CONFIGURED");

  const languageCode = languageForCountry(countryCode);
  const localCountry = localCountryName(countryCode, languageCode, countryName);
  const regionCode = countryCode.toLowerCase();
  let calls = 0;
  let stoppedByBudget = false;
  const budgetLeft = () => calls < maxCalls;

  // 1. Limites da cidade (1 chamada). Sem eles, não há como dividir a área.
  const areaPayload = await requestPage(
    apiKey,
    { textQuery: [city, region, localCountry].filter(Boolean).join(", "), languageCode, regionCode, pageSize: 1 },
    "places.viewport",
  );
  calls += 1;
  const area = validViewport(areaPayload.places?.[0]);
  if (!area) throw new Error("SWEEP_AREA_NOT_FOUND");

  // 2. Fila de partes: 3x3 da cidade, para cada variação do nicho. Parte com 60 resultados é dividida em 4.
  type Task = { query: string; cell: Viewport; depth: number };
  const queue: Task[] = queries.flatMap((query) => splitViewport(area, 3).map((cell) => ({ query, cell, depth: 0 })));
  const places = new Map<string, GooglePlace>();
  let cells = 0;
  let saturatedCells = 0;
  let stoppedByLimit = false;
  let stoppedByError = false;

  const runTask = async (task: Task) => {
    let pageToken: string | undefined;
    let found = 0;
    let pages = 0;
    do {
      if (!budgetLeft()) {
        stoppedByBudget = true;
        return;
      }
      if (stoppedByError) return;
      calls += 1;
      pages += 1;
      let payload: GoogleTextSearchResponse;
      try {
        payload = await requestPage(apiKey, {
        textQuery: task.query,
        languageCode,
        regionCode,
        pageSize: 20,
        includePureServiceAreaBusinesses: true,
        locationRestriction: { rectangle: task.cell },
        ...(pageToken ? { pageToken } : {}),
        });
      } catch (error) {
        console.error("Sweep page failed", error);
        stoppedByError = true;
        return;
      }
      for (const place of payload.places ?? []) {
        found += 1;
        if (place.id && !places.has(place.id)) places.set(place.id, place);
      }
      pageToken = payload.nextPageToken;
    } while (pageToken && pages < 3);
    cells += 1;
    // 60 resultados = o Google cortou. Divide a parte em 4 para achar o resto (uma vez só).
    if (found >= MAX_RESULTS) {
      if (task.depth < 1) queue.push(...splitViewport(task.cell, 2).map((cell) => ({ query: task.query, cell, depth: task.depth + 1 })));
      else saturatedCells += 1;
    }
  };

  // Duas partes por vez evitam rajadas que podem acionar o limite temporário
  // da Places API; respostas 429 ainda são repetidas por requestPage.
  while (queue.length && budgetLeft() && !stoppedByError) {
    if (places.size >= maxCompanies) {
      stoppedByLimit = true;
      break;
    }
    const batch = queue.splice(0, 2);
    await Promise.all(batch.map(runTask));
    if (queue.length && budgetLeft() && !stoppedByError) await wait(250);
  }
  if (queue.length && !budgetLeft() && !stoppedByError) stoppedByBudget = true;

  const all = [...places.values()];
  if (all.length > maxCompanies) stoppedByLimit = true;
  const companies = await buildCompanies(all.slice(0, maxCompanies), { query: queries[0], countryCode, countryName, region, city }, 12);
  return { companies, calls, cells, saturatedCells, stoppedByBudget, stoppedByLimit, stoppedByError };
}
