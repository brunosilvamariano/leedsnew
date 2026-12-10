import assert from "node:assert/strict";
import { defaultProspectProfile, qualifyCompany } from "../src/lib/prospect-qualification.ts";
import { assessSiteQuality } from "../src/lib/website-signals.ts";
import type { Company } from "../src/data/companies.ts";

const company: Company = {
  id: "fixture:dentist", initials: "CD", name: "Clínica de exemplo", legalName: "", document: "",
  niche: "Clínica odontológica", city: "São Paulo", state: "SP", neighborhood: "", address: "",
  countryCode: "BR", score: 0, status: "Baixo potencial", updatedAt: "Agora", source: "Fixture",
  reasons: [], phone: "+5511999999999", whatsapp: "+5511999999999", reviewCount: 60,
  businessStatus: "OPERATIONAL", observedAt: new Date().toISOString(),
};
const profile = { ...defaultProspectProfile, targetNiches: ["clínica odontológica"], targetCities: ["Sao Paulo"] };
const qualified = qualifyCompany(company, profile);
assert.equal(qualified.priority, "Alta", "An active business matching the offer and with a reachable channel can be prioritized.");
assert(qualified.cautions.some((text) => text.includes("Confirme se a empresa possui outro site")), "Missing listing URL must carry a verification caveat.");

for (const businessStatus of ["CLOSED_PERMANENTLY", "CLOSED_TEMPORARILY"] as const) {
  const result = qualifyCompany({ ...company, businessStatus }, profile);
  assert.equal(result.priority, "Não abordar");
  assert.equal(result.score, 0);
}
assert.equal(qualifyCompany({ ...company, doNotContact: true }, profile).priority, "Não abordar");
assert.equal(qualifyCompany(company, { ...profile, excludedNiches: ["odontológica"] }).priority, "Não abordar");

const sparse = qualifyCompany({ ...company, phone: undefined, whatsapp: undefined, reviewCount: 0, businessStatus: undefined }, profile);
assert.equal(sparse.reach, 0);
assert(sparse.score < 40);
assert.notEqual(sparse.priority, "Alta", "Incomplete profiles must not rise to the top merely because data is missing.");
assert(sparse.evidence < qualified.evidence);

const unconfirmedWhatsapp = qualifyCompany({ ...company, whatsapp: undefined, whatsappLikely: company.phone }, profile);
assert(unconfirmedWhatsapp.reach < qualified.reach, "A likely WhatsApp number is not a confirmed WhatsApp channel.");
assert(unconfirmedWhatsapp.cautions.some((text) => text.includes("apenas provável")));

const unknownSite = qualifyCompany({ ...company, website: "https://example.com", websiteStatus: "unknown" }, profile);
const healthySite = qualifyCompany({ ...company, website: "https://example.com", websiteStatus: "ok", websiteHealth: 98 }, profile);
assert(unknownSite.need < qualified.need, "An unanalyzed website must not be treated as a missing or weak website.");
assert.notEqual(unknownSite.priority, "Alta");
assert.notEqual(healthySite.priority, "Alta");
assert(healthySite.question.includes("etapa manual"), "Healthy sites should lead to discovery about real systems/catalog needs.");
assert(qualifyCompany({ ...company, reviewCount: 2 }, profile).priority !== "Alta");

const outOfProfile = qualifyCompany(company, { ...profile, targetNiches: ["Restaurante"], targetCities: ["Curitiba"] });
assert(outOfProfile.score < 50);
const noHistory = qualifyCompany(company);
const withHistory = qualifyCompany(company, defaultProspectProfile, [{ ...company, id: "won:1" }]);
assert(withHistory.fit > noHistory.fit);
assert(withHistory.fit - noHistory.fit <= 10, "Won-client similarity has modest weight.");
assert(withHistory.reasons.some((text) => text.includes("Ganho")));
assert.equal(qualifyCompany(company, defaultProspectProfile, [company]).fit, noHistory.fit, "A prospect cannot match itself as a won client.");

const stale = qualifyCompany({ ...company, observedAt: "2020-01-01T00:00:00.000Z" });
assert(stale.cautions.some((text) => text.includes("30 dias")));
const general = qualifyCompany(company, { ...profile, service: "general" });
assert(general.cautions.some((text) => text.includes("necessidade da sua oferta")));
assert.notEqual(general.priority, "Alta", "A general offer's need is not inferred from missing website data.");

const html = '<html><head><title>Empresa</title><meta name="viewport" content="width=device-width"><meta name="description" content="Uma descrição detalhada da empresa"></head><body><a href="/privacidade">Privacidade</a></body></html>';
const normal = assessSiteQuality(html, new URL("https://example.com"), 100, "BR");
const builder = assessSiteQuality(html.replace("</body>", '<script src="https://static.wixstatic.com/test.js"></script></body>'), new URL("https://example.com"), 100, "BR");
assert.equal(builder.health, normal.health, "A builder platform alone must not lower the website score.");
const limited = assessSiteQuality('<html><head><title>Empresa</title></head><body>© 2020</body></html>', new URL("https://example.com"), 100, "PT");
assert(limited.issues.find((item) => item.code === "no-mobile")?.label.includes("conferir"));
assert(!limited.issues.some((item) => /site parado|obrigatóri|risco RGPD|Sem versão para celular/i.test(item.label)), "Static HTML should not assert commercial or legal facts it did not establish.");

console.log("Qualification checks passed: closure/exclusion, profile fit, reachable contacts, evidence, uncertainty, won-client similarity and factual site signals.");
