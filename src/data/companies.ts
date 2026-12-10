export type Company = {
  websiteCheckedAt?: string;
  id: string;
  initials: string;
  name: string;
  legalName: string;
  document: string;
  niche: string;
  city: string;
  state: string;
  neighborhood: string;
  country?: string;
  countryCode?: string;
  address: string;
  website?: string;
  instagram?: string;
  whatsapp?: string;
  /** Telemóvel sem link de WhatsApp no site: provavelmente tem WhatsApp, mas não foi confirmado. */
  whatsappLikely?: string;
  /** Por que o WhatsApp é provável: botão no site, celular ou fixo (WhatsApp Business). */
  whatsappLikelyKind?: "widget" | "mobile" | "landline";
  /** true quando o site foi lido: aí "sem Instagram" é real; false/ausente = não verificado. */
  instagramChecked?: boolean;
  whatsappChecked?: boolean;
  phone?: string;
  email?: string;
  score: number;
  status: "Alto potencial" | "Médio potencial" | "Baixo potencial";
  scoreVersion?: number;
  contactScore?: number;
  contactStatus?: "Contato fácil" | "Contato moderado" | "Contato limitado";
  updatedAt: string;
  source: string;
  /** Situação informada pela fonte, sem inferir atividade a partir das avaliações. */
  businessStatus?: "OPERATIONAL" | "CLOSED_TEMPORARILY" | "CLOSED_PERMANENTLY";
  /** Instante real da consulta à fonte, em ISO 8601. */
  observedAt?: string;
  reasons: string[];
  latitude?: number;
  longitude?: number;
  rating?: number;
  reviewCount?: number;
  placeId?: string;
  googleMapsUrl?: string;
  /** Resultado da análise do site: ok, fora do ar ou não analisado (bloqueou a verificação). */
  websiteStatus?: "ok" | "unreachable" | "unknown";
  /** Nota do site de 0 a 100 (100 = sem problemas encontrados). */
  websiteHealth?: number;
  websiteIssues?: { code: string; label: string }[];
  /** Motivo quando o site não pôde ser analisado. */
  websiteNote?: string;
};
