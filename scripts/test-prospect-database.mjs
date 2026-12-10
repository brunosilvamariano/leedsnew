// Real compiled Next.js handlers + PostgreSQL, exclusively in a provisioned local test database.
// Does not create/drop databases, load .env files, connect WhatsApp or send messages.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const target = process.env.TEST_DATABASE_URL;
if (!target || process.env.DATABASE_URL !== target) throw new Error("Set matching explicit DATABASE_URL and TEST_DATABASE_URL for the isolated test database.");
const database = new URL(target);
if (!["postgres:", "postgresql:"].includes(database.protocol)
  || !["localhost", "127.0.0.1", "[::1]"].includes(database.hostname)
  || !/^\/bizpeek_prospect_test_[a-z0-9_]+$/.test(database.pathname)) {
  throw new Error("Use only a local database named bizpeek_prospect_test_<unique suffix>.");
}
if (process.env.TEST_IN_PROCESS !== "true") throw new Error("TEST_IN_PROCESS=true is required; this script does not use an HTTP server.");
if (process.env.BILLING_ENABLED !== "false" || process.env.REQUIRE_EMAIL_VERIFICATION !== "false") throw new Error("Set BILLING_ENABLED=false and REQUIRE_EMAIL_VERIFICATION=false for synthetic account tests.");
const base = new URL(process.env.TEST_BASE_URL || "http://localhost:3147").origin;
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname)) throw new Error("Use a local TEST_BASE_URL.");
if (new URL(process.env.BETTER_AUTH_URL || "http://invalid.test").origin !== base) throw new Error("BETTER_AUTH_URL must match TEST_BASE_URL.");

// Disable every outbound integration before loading compiled application modules.
for (const key of ["WHATSAPP_BRIDGE_SECRET", "WHATSAPP_ACCESS_TOKEN", "GOOGLE_PLACES_API_KEY", "RESEND_API_KEY", "EMAIL_FROM", "STRIPE_SECRET_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) process.env[key] = "";
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error("Outbound HTTP is disabled in the isolated database smoke test."); };
const { PrismaClient } = await import("@prisma/client");
const { dispatch } = await import("./dispatch-test.mjs");
const db = new PrismaClient({ datasourceUrl: target });
const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`;
const password = `Synthetic-Only-${randomUUID()}!`;
const checks = [];
function check(name, condition) { assert(condition, name); checks.push(name); console.log(`PASS ${name}`); }
async function call(route, { method = "GET", body, cookie, origin = base } = {}) {
  const response = await dispatch(`${base}${route}`, {
    method,
    headers: { Origin: origin, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "manual",
  });
  const text = await response.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, headers: response.headers };
}
async function signup(suffix) {
  const result = await call("/api/auth/sign-up/email", { method: "POST", body: { name: `Synthetic Prospect ${suffix}`, email: `prospect-${stamp}-${suffix}@example.test`, password } });
  assert.equal(result.status, 200, `Synthetic signup failed: ${JSON.stringify(result.data)}`);
  const cookie = result.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  assert(cookie, "Signup must return a real authentication cookie.");
  return { id: result.data.user.id, cookie };
}

try {
  const connectedDatabase = await db.$queryRaw`SELECT current_database() AS name`;
  check("Connection is the explicitly named isolated test database", connectedDatabase[0].name === database.pathname.slice(1));
  check("Anonymous records access denied", (await call("/api/records")).status === 401);
  const a = await signup("a"), b = await signup("b");
  check("Synthetic signups create ordinary users", (await db.user.findUnique({ where: { id: a.id } })).role === "USER");
  const profile = {
    sellerName: "Bruno Teste", companyName: "Negócio fictício", offer: "sites, sistemas e catálogos",
    benefit: "facilitar pedidos e orçamentos", targetNiches: ["Clínica"], targetCities: ["São Paulo"],
    excludedNiches: [], minReviews: 5, service: "websites",
  };
  const firstProfile = await call("/api/prospect-profile", { method: "PUT", cookie: a.cookie, body: profile });
  assert.equal(firstProfile.status, 200, JSON.stringify(firstProfile.data));
  const updatedProfile = await call("/api/prospect-profile", { method: "PUT", cookie: a.cookie, body: { ...profile, minReviews: 10 } });
  assert.equal(updatedProfile.status, 200, JSON.stringify(updatedProfile.data));
  check("Prospect profile is a persisted singleton per user", await db.workspaceRecord.count({ where: { userId: a.id, kind: "prospect-profile" } }) === 1);
  const listedA = await call("/api/records", { cookie: a.cookie });
  check("Profile changes appear in actual records API", listedA.status === 200 && listedA.data.some((record) => record.kind === "prospect-profile" && record.data.minReviews === 10));
  const listedB = await call("/api/records", { cookie: b.cookie });
  check("Other user cannot read the private prospect profile", listedB.status === 200 && !listedB.data.some((record) => record.id === firstProfile.data.id));
  check("Cross-origin profile mutation denied", (await call("/api/prospect-profile", { method: "PUT", cookie: a.cookie, origin: "https://foreign.example.test", body: profile })).status === 403);

  const leadData = { id: `synthetic-company:${stamp}`, name: "Empresa fictícia para teste", niche: "Clínica", city: "São Paulo", score: 74, stage: "Novo", value: 0, whatsapp: "+5511999991234", countryCode: "BR", confirmedNeed: "Validar pedidos", decisionMaker: "Pessoa fictícia" };
  const created = await call("/api/records", { method: "POST", cookie: a.cookie, body: { kind: "lead", data: leadData } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const leadId = created.data.id;
  check("Lead qualification fields persist through actual route", (await db.workspaceRecord.findUnique({ where: { id: leadId } })).data.confirmedNeed === "Validar pedidos");
  check("Other user cannot register contact with private lead", (await call("/api/contacts", { method: "POST", cookie: b.cookie, body: { leadId, requestId: randomUUID() } })).status === 404);
  check("Other user cannot update private lead", (await call("/api/records", { method: "POST", cookie: b.cookie, body: { id: leadId, kind: "lead", data: { ...leadData, name: "Unauthorized" } } })).status === 404);

  const input = { leadId, requestId: randomUUID(), channel: "WhatsApp", message: "Registro sintético de contato manual; nenhuma mensagem real.", followUpAt: new Date(Date.now() + 86400000).toISOString() };
  const concurrent = await Promise.all([1, 2].map(() => call("/api/contacts", { method: "POST", cookie: a.cookie, body: input })));
  check("Concurrent identical contacts complete through real SQL advisory lock", concurrent.every((result) => result.status === 200));
  const history = await db.workspaceRecord.findMany({ where: { userId: a.id, kind: "event" } });
  check("Concurrent replay creates exactly one contact history and one follow-up", history.length === 2 && history.filter((record) => record.data.done).length === 1 && history.filter((record) => !record.data.done).length === 1);
  const contactEvent = history.find((record) => record.data.done), followUp = history.find((record) => !record.data.done);
  check("Manual history preserves message and honest manual status", contactEvent.data.detail === input.message && contactEvent.data.outreach.status === "manual");
  check("Follow-up date and lead relationship persist", followUp.data.date === input.followUpAt && followUp.data.leadId === leadId);
  let stored = await db.workspaceRecord.findUnique({ where: { id: leadId } });
  check("Contact transaction updates lead stage and contact timestamp", stored.data.stage === "Contatado" && Boolean(stored.data.contactAt));
  check("Subsequent replay succeeds without duplicated events", (await call("/api/contacts", { method: "POST", cookie: a.cookie, body: input })).status === 200 && await db.workspaceRecord.count({ where: { userId: a.id, kind: "event" } }) === 2);
  check("History deletion is denied by actual API", (await call(`/api/records?id=${encodeURIComponent(contactEvent.id)}`, { method: "DELETE", cookie: a.cookie })).status === 409);

  const blocked = await call("/api/records", { method: "POST", cookie: a.cookie, body: { id: leadId, kind: "lead", data: { ...stored.data, doNotContact: true } } });
  assert.equal(blocked.status, 200, JSON.stringify(blocked.data));
  check("Real do-not-contact state rejects a new contact transaction", (await call("/api/contacts", { method: "POST", cookie: a.cookie, body: { leadId, requestId: randomUUID() } })).status === 409);
  check("Blocked contact creates no new event", await db.workspaceRecord.count({ where: { userId: a.id, kind: "event" } }) === 2);

  process.env.WHATSAPP_ALLOWED_USER_IDS = a.id;
  process.env.WHATSAPP_ALLOWED_USER_EMAILS = "";
  const session = await call("/api/outreach/whatsapp/session", { cookie: a.cookie });
  check("Authorized WhatsApp session reports unconfigured without contacting bridge", session.status === 200 && session.data.configured === false && session.data.status === "disconnected");
  check("Other user cannot control the shared sender", (await call("/api/outreach/whatsapp/session", { cookie: b.cookie })).status === 403);
  const noSend = await call("/api/outreach/whatsapp", { method: "POST", cookie: a.cookie, body: { leadId, requestId: randomUUID(), message: "Synthetic disabled send" } });
  check("Missing bridge config rejects system send before any provider call", noSend.status === 503);
  check("Disabled sender does not create outbound history", await db.workspaceRecord.count({ where: { userId: a.id, kind: "event" } }) === 2);
  console.log(`Real PostgreSQL prospect smoke passed: ${checks.length} checks. Compiled handlers, real authentication and advisory-lock transactions; isolated synthetic data only, no external messages.`);
} finally {
  globalThis.fetch = originalFetch;
  await db.$disconnect();
}
