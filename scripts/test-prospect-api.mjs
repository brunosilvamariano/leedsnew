// Offline handler integration tests: real route code and Zod schemas, in-memory Prisma.
// No .env, database, HTTP server, provider credentials or message transmission.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as crypto from "node:crypto";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const origin = "https://bizpeek.test";
const state = { user: { id: "user:a" }, writable: true, records: new Map(), beforeTransaction: null, writes: 0 };
const copy = (value) => structuredClone(value);
function matches(record, where = {}) {
  return Object.entries(where).every(([key, expected]) => {
    if (key === "data") return expected.path.reduce((value, segment) => value?.[segment], record.data) === expected.equals;
    if (typeof expected === "object" && expected !== null && "in" in expected) return expected.in.includes(record[key]);
    return record[key] === expected;
  });
}
const records = {
  async findFirst({ where }) { return copy([...state.records.values()].find((record) => matches(record, where)) ?? null); },
  async findMany({ where, skip = 0, select } = {}) {
    return copy([...state.records.values()].filter((record) => matches(record, where)).slice(skip).map((record) => select ? Object.fromEntries(Object.keys(select).map((key) => [key, record[key]])) : record));
  },
  async count({ where }) { return [...state.records.values()].filter((record) => matches(record, where)).length; },
  async create({ data }) {
    const record = { ...copy(data), id: data.id ?? crypto.randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    assert(!state.records.has(record.id), "Unique event IDs must not be duplicated.");
    state.records.set(record.id, record); state.writes++;
    return copy(record);
  },
  async updateMany({ where, data }) {
    let count = 0;
    for (const [id, record] of state.records) if (matches(record, where)) { state.records.set(id, { ...record, ...copy(data) }); count++; state.writes++; }
    return { count };
  },
  async deleteMany({ where }) {
    let count = 0;
    for (const [id, record] of state.records) if (matches(record, where)) { state.records.delete(id); count++; state.writes++; }
    return { count };
  },
  async upsert({ where, create, update }) {
    const previous = await this.findFirst({ where });
    if (!previous) return this.create({ data: create });
    await this.updateMany({ where, data: update });
    return this.findFirst({ where });
  },
};
const prisma = {
  workspaceRecord: records,
  async $executeRaw() { return 1; },
  async $transaction(fn) {
    if (state.beforeTransaction) { const hook = state.beforeTransaction; state.beforeTransaction = null; hook(); }
    const snapshot = copy(state.records), writes = state.writes;
    try { return await fn(prisma); }
    catch (error) { state.records = snapshot; state.writes = writes; throw error; }
  },
};
const cache = new Map();
function load(relative) {
  const filename = path.resolve(root, relative);
  if (cache.has(filename)) return cache.get(filename).exports;
  assert(filename.startsWith(`${root}${path.sep}`), "Test module must remain inside the project.");
  const source = fs.readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  cache.set(filename, module);
  const mockRequire = (name) => {
    if (name === "next/server") return { NextResponse: { json: (body, options) => Response.json(body, options) } };
    if (name === "@/lib/access") return { currentUser: async () => state.user, validOrigin: (request) => request.headers.get("origin") === origin };
    if (name === "@/lib/billing") return { canWrite: async () => state.writable };
    if (name === "@/lib/prisma") return { prisma };
    if (name === "@prisma/client") return { Prisma: {} };
    if (name === "node:crypto") return crypto;
    if (name === "zod") return require("zod");
    if (name.startsWith("@/")) return load(`src/${name.slice(2)}.ts`);
    if (name.startsWith(".")) return load(path.relative(root, path.resolve(path.dirname(filename), `${name}.ts`)));
    throw new Error(`Unexpected runtime dependency in offline test: ${name}`);
  };
  new vm.Script(`(function(require,module,exports){${compiled}\n})`, { filename }).runInThisContext()(mockRequire, module, module.exports);
  return module.exports;
}

const contacts = load("src/app/api/contacts/route.ts");
const profileRoute = load("src/app/api/prospect-profile/route.ts");
const recordRoute = load("src/app/api/records/route.ts");
const { defaultProspectProfile } = load("src/lib/prospect-qualification.ts");
function reset() { state.user = { id: "user:a" }; state.writable = true; state.records.clear(); state.beforeTransaction = null; state.writes = 0; }
function lead(id = "lead:a", userId = "user:a", extra = {}) {
  const record = { id, userId, kind: "lead", data: { id: `company:${id}`, name: "Empresa de teste", score: 70, stage: "Novo", ...extra } };
  state.records.set(id, copy(record)); return record;
}
function request(url, body, { method = "POST", requestOrigin = origin, raw } = {}) {
  return new Request(`${origin}${url}`, { method, headers: { "content-type": "application/json", ...(requestOrigin ? { origin: requestOrigin } : {}) }, body: method === "GET" || method === "DELETE" ? undefined : raw ?? JSON.stringify(body) });
}
const contact = (body, options) => contacts.POST(request("/api/contacts", body, options));
const putProfile = (body, options) => profileRoute.PUT(request("/api/prospect-profile", body, { ...options, method: "PUT" }));
const save = (body, options) => recordRoute.POST(request("/api/records", body, options));
const remove = (id) => recordRoute.DELETE(request(`/api/records?id=${encodeURIComponent(id)}`, null, { method: "DELETE" }));
async function status(result, code, label) { const response = await result; assert.equal(response.status, code, `${label}: ${await response.clone().text()}`); return response; }
let passed = 0;
const failures = [];
async function test(name, run) {
  reset();
  try { await run(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error instanceof Error ? error.message : error}`); }
}

await test("Authentication, origin and write authorization protect both routes", async () => {
  state.user = null;
  await status(contact({ leadId: "lead:a" }), 401, "Anonymous contact");
  await status(putProfile(defaultProspectProfile), 401, "Anonymous profile");
  state.user = { id: "user:a" };
  await status(contact({ leadId: "lead:a" }, { requestOrigin: "https://elsewhere.test" }), 403, "Foreign origin contact");
  await status(putProfile(defaultProspectProfile, { requestOrigin: "https://elsewhere.test" }), 403, "Foreign origin profile");
  await status(contact({ leadId: "lead:a" }, { requestOrigin: null }), 403, "Missing origin");
  state.writable = false;
  await status(contact({ leadId: "lead:a" }), 402, "Read-only contact");
  await status(putProfile(defaultProspectProfile), 402, "Read-only profile");
  assert.equal(state.writes, 0);
});
await test("Malformed, oversized and invalid-date contacts fail before writes", async () => {
  lead();
  await status(contact(null, { raw: "{" }), 400, "Malformed JSON");
  await status(contact(null, { raw: "x".repeat(12001) }), 413, "Oversized contact");
  await status(contact({ leadId: "lead:a", followUpAt: "not-a-date" }), 400, "Invalid return date");
  await status(contact({ leadId: "lead:a", followUpAt: "2020-01-01T00:00:00.000Z" }), 400, "Past return date");
  await status(contact({ leadId: "lead:a", message: "x".repeat(4001) }), 400, "Oversized message");
  await status(contact({ leadId: "lead:a", requestId: "invalid" }), 400, "Invalid idempotency key");
  assert.equal(state.writes, 0);
});
await test("Contact ownership and do-not-contact/closed/terminal-stage exclusions", async () => {
  lead("lead:b", "user:b");
  await status(contact({ leadId: "lead:b" }), 404, "Other user's lead");
  for (const extra of [{ doNotContact: true }, { stage: "Ganho" }, { stage: "Perdido" }, { businessStatus: "CLOSED_PERMANENTLY" }, { businessStatus: "CLOSED_TEMPORARILY" }]) {
    lead("lead:a", "user:a", extra);
    await status(contact({ leadId: "lead:a" }), 409, `Excluded ${JSON.stringify(extra)}`);
  }
  assert.equal(state.writes, 0);
});
await test("Manual contact and follow-up persist once with idempotent replay", async () => {
  lead();
  const body = { leadId: "lead:a", requestId: crypto.randomUUID(), channel: "WhatsApp", message: "Conversa registrada pelo usuário.", followUpAt: new Date(Date.now() + 86400000).toISOString() };
  await status(contact(body), 200, "Contact");
  const writes = state.writes;
  await status(contact(body), 200, "Replay");
  assert.equal(state.writes, writes, "Retry must not create another contact, event or follow-up.");
  assert.equal(state.records.size, 3);
  const events = [...state.records.values()].filter((row) => row.kind === "event");
  assert.equal(events.filter((row) => row.data.done).length, 1);
  assert.equal(events.filter((row) => !row.data.done).length, 1);
  const history = events.find((row) => row.data.done);
  assert.equal(history.data.detail, body.message);
  assert.equal(history.data.outreach.status, "manual", "Opening WhatsApp must never be logged as confirmed delivery.");
  assert.equal(state.records.get("lead:a").data.stage, "Contatado");
  assert(state.records.get("lead:a").data.contactAt);
});
await test("Idempotency keys cannot silently suppress a different lead's contact", async () => {
  lead(); lead("lead:second");
  const requestId = crypto.randomUUID();
  await status(contact({ leadId: "lead:a", requestId }), 200, "First lead");
  const result = await contact({ leadId: "lead:second", requestId });
  assert([200, 409].includes(result.status));
  if (result.status === 200) assert.equal(state.records.get("lead:second").data.stage, "Contatado", "Success must mean the second lead was recorded.");
});
await test("Fresh transaction state prevents a concurrent blocked or closed contact", async () => {
  for (const extra of [{ doNotContact: true }, { businessStatus: "CLOSED_PERMANENTLY" }]) {
    reset(); lead();
    state.beforeTransaction = () => { lead("lead:a", "user:a", extra); };
    await status(contact({ leadId: "lead:a", requestId: crypto.randomUUID() }), 409, "Changed lead state");
    assert.equal(state.writes, 0, "A blocked transaction must not partially write history.");
  }
});
await test("Profile schema strips client ownership fields and persists per user", async () => {
  const profile = { ...defaultProspectProfile, sellerName: "  Bruno  ", offer: "Sites e sistemas", userId: "user:b", id: "stolen", kind: "lead" };
  const response = await status(putProfile(profile), 200, "Profile save");
  const saved = await response.json();
  assert.equal(saved.id, "prospect-profile:user:a");
  assert.equal(saved.userId, "user:a");
  assert.equal(saved.data.sellerName, "Bruno");
  assert.equal(saved.data.userId, undefined);
  state.user = { id: "user:b" };
  await status(putProfile(defaultProspectProfile), 200, "Second user's profile");
  assert.equal(state.records.size, 2);
  assert.equal(state.records.get("prospect-profile:user:a").data.offer, "Sites e sistemas");
});
await test("Invalid profiles reject malformed data, excessive filters and large payloads", async () => {
  await status(putProfile({ ...defaultProspectProfile, minReviews: -1 }), 400, "Negative review threshold");
  await status(putProfile({ ...defaultProspectProfile, targetNiches: Array(31).fill("Clínica") }), 400, "Excessive niche filters");
  await status(putProfile({ ...defaultProspectProfile, service: "unknown" }), 400, "Unknown service");
  await status(putProfile(null, { raw: "{" }), 400, "Malformed profile JSON");
  await status(putProfile(null, { raw: "x".repeat(15001) }), 413, "Oversized profile");
  assert.equal(state.writes, 0);
});
await test("CRM qualification fields validate and cannot mutate another user's lead", async () => {
  lead(); lead("lead:b", "user:b");
  const data = { ...state.records.get("lead:a").data, decisionMaker: "Diretora", confirmedNeed: "Organizar pedidos", budget: "A confirmar", timing: "Próximo mês", lossReason: "", doNotContact: true, whatsappOptIn: false, whatsappConsentNote: "Não autorizado" };
  await status(save({ id: "lead:a", kind: "lead", data }), 200, "Qualification fields");
  assert.equal(state.records.get("lead:a").data.doNotContact, true);
  assert.equal(state.records.get("lead:a").data.confirmedNeed, "Organizar pedidos");
  await status(save({ id: "lead:a", kind: "lead", data: { ...data, doNotContact: "false" } }), 400, "Boolean validation");
  await status(save({ id: "lead:b", kind: "lead", data }), 404, "Foreign update");
  await status(remove("lead:b"), 404, "Foreign delete");
  assert.equal(state.records.get("lead:b").userId, "user:b");
  await status(save({ kind: "prospect-profile", data: defaultProspectProfile }), 400, "Generic records cannot forge a profile");
});
await test("Outreach history is immutable and event links enforce lead ownership", async () => {
  lead(); lead("lead:b", "user:b");
  await status(contact({ leadId: "lead:a", requestId: crypto.randomUUID() }), 200, "Create history");
  const history = [...state.records.values()].find((row) => row.kind === "event");
  await status(save({ id: history.id, kind: "event", data: { ...history.data, detail: "Changed history" } }), 409, "History edit");
  await status(remove(history.id), 409, "History deletion");
  assert(state.records.has(history.id), "Deleting history must not remove the idempotency record.");
  await status(save({ kind: "event", data: { title: "Activity", date: new Date().toISOString(), leadId: "lead:b", detail: "", done: false, type: "Follow-up" } }), 404, "Foreign lead link");
});
assert.equal(failures.length, 0, `${failures.length} offline API scenario(s) failed: ${failures.join("; ")}`);
console.log(`Offline prospect API checks passed: ${passed} scenarios. Real handlers and schemas; mocked auth/billing/Prisma; no real database or provider exercised.`);
