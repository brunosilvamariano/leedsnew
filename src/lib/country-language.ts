/**
 * Idioma usado na busca do Google Places para cada país.
 * Buscar no idioma local melhora muito os resultados fora do Brasil.
 */
const COUNTRY_LANGUAGE: Record<string, string> = {
  BR: "pt-BR",
  PT: "pt-PT",
  AO: "pt-PT",
  MZ: "pt-PT",
  ES: "es",
  MX: "es",
  AR: "es",
  CL: "es",
  CO: "es",
  PE: "es",
  UY: "es",
  PY: "es",
  IT: "it",
  FR: "fr",
  BE: "fr",
  LU: "fr",
  MC: "fr",
  DE: "de",
  AT: "de",
  CH: "de",
  LI: "de",
  NL: "nl",
  GB: "en",
  IE: "en",
  US: "en",
  CA: "en",
  AU: "en",
  NZ: "en",
  MT: "en",
  PL: "pl",
  SE: "sv",
  DK: "da",
  NO: "no",
  FI: "fi",
  GR: "el",
  CZ: "cs",
  RO: "ro",
  HU: "hu",
};

/** Palavra que liga o nicho ao local ("limpeza de sofás em Porto"). */
const LOCATION_CONNECTOR: Record<string, string> = {
  pt: "em",
  es: "en",
  it: "a",
  fr: "à",
  de: "in",
  nl: "in",
  en: "in",
};

export function languageForCountry(countryCode: string) {
  return COUNTRY_LANGUAGE[countryCode.toUpperCase()] ?? "en";
}

export function locationConnector(language: string) {
  return LOCATION_CONNECTOR[language.slice(0, 2)] ?? "";
}

/** Nome do país no idioma da busca (ex.: "Italia" em vez de "Itália"). */
export function localCountryName(countryCode: string, language: string, fallback: string) {
  try {
    return new Intl.DisplayNames([language], { type: "region" }).of(countryCode.toUpperCase()) || fallback;
  } catch {
    return fallback;
  }
}

/** Nome do idioma em português, para dicas na interface ("italiano"). */
export function languageLabel(language: string) {
  try {
    return new Intl.DisplayNames(["pt-BR"], { type: "language" }).of(language) ?? language;
  } catch {
    return language;
  }
}
