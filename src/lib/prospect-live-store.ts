import type { Company } from "@/data/companies";
import { qualifyCompany } from "./prospect-qualification";

export type SearchSnapshot = {
  id: string;
  createdAt: string;
  query: string;
  state: string;
  regionName?: string;
  countryCode?: string;
  countryName?: string;
  city: string;
  neighborhood?: string;
  resultCount: number;
  pagesFetched: number;
  durationMs: number;
  companies: Company[];
};

export type SearchHistoryMetric = Omit<SearchSnapshot, "companies"> & {
  noWebsite: number;
  instagram: number;
  whatsapp: number;
  highPotential: number;
  averageScore: number;
};

import {
  allRecords,
  saveRecord,
  removeRecord,
  subscribeRecords,
} from "./records-client";
export function readLastSearch(): SearchSnapshot | null {
  return (
    (allRecords()
      .filter((r) => r.kind === "search")
      .at(-1)?.data as unknown as SearchSnapshot) || null
  );
}
export function readSearchHistory(): SearchHistoryMetric[] {
  return allRecords()
    .filter((r) => r.kind === "search")
    .map((r) => {
      const s = r.data as unknown as SearchSnapshot;
      return {
        ...s,
        noWebsite: s.companies.filter((c) => !c.website).length,
        instagram: s.companies.filter((c) => c.instagram).length,
        whatsapp: s.companies.filter((c) => c.whatsapp).length,
        highPotential: s.companies.filter(
          (c) => qualifyCompany(c).priority === "Alta",
        ).length,
        averageScore: s.companies.length
          ? Math.round(
              s.companies.reduce((a, c) => a + qualifyCompany(c).score, 0) /
                s.companies.length,
            )
          : 0,
      };
    });
}
export function readStoredCompanies(key: "leads" | "favorites"): Company[] {
  return allRecords()
    .filter((r) => r.kind === (key === "leads" ? "lead" : "favorite"))
    .map((r) => r.data as unknown as Company);
}

// O histórico mantém uma amostra compatível com o limite da API de registros.
// A varredura completa continua exibindo todos os resultados na tela atual.
const SEARCH_HISTORY_COMPANY_LIMIT = 60;

export async function storeLiveSearch(snapshot: SearchSnapshot) {
  await saveRecord("search", {
    ...snapshot,
    companies: [...snapshot.companies]
      .sort((a, b) => qualifyCompany(b).score - qualifyCompany(a).score)
      .slice(0, SEARCH_HISTORY_COMPANY_LIMIT),
  });
}
const pendingLeadAdds = new Map<string, Promise<void>>();
export async function addLeadCompany(company: Company) {
  const pending = pendingLeadAdds.get(company.id);
  if (pending) return pending;
  if (readStoredCompanies("leads").some((c) => c.id === company.id)) return;
  const operation = saveRecord("lead", { ...company, stage: "Novo", value: 0 })
    .then(() => {})
    .finally(() => pendingLeadAdds.delete(company.id));
  pendingLeadAdds.set(company.id, operation);
  return operation;
}
export async function toggleFavoriteCompany(company: Company) {
  const existing = allRecords().find(
    (r) => r.kind === "favorite" && r.data.id === company.id,
  );
  if (existing) await removeRecord(existing.id);
  else await saveRecord("favorite", company);
  return !existing;
}
export const subscribeProspectData = subscribeRecords;
