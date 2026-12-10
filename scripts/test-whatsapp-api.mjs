// Offline WhatsApp route integration: real handlers/schemas/reservation helper, fake transport and in-memory Prisma.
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
const state = { user: { id: "user:a", role: "ADMIN" }, writable: true, allowed: true, configured: true, session: { status: "ready" }, records: new Map(), beforeTransaction: null, beforeSend: null, writes: 0, sends: [], sessionCalls: [], forceReservation: null, result: { status: "sent", providerId: "fake:accepted" }, failNextUpdate: false };
const fakeConfig = { url: "http://127.0.0.1:1", secret: "fake-private-key-never-exposed-to-user" };
class KnownRequestError extends Error { constructor(code) { super(code); this.code = code; } }
let realServer;
const copy = (value) => structuredClone(value);
function matches(record, where = {}) {
  return Object.entries(where).every(([key, expected]) => {
    if (key === "data") return expected.path.reduce((value, segment) => value?.[segment], record.data) === expected.equals;
    if (typeof expected === "object" && expected !== null && "gte" in expected) return Date.parse(record[key]) >= expected.gte.getTime();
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
    if (state.records.has(record.id)) throw new KnownRequestError("P2002");
    state.records.set(record.id, record); state.writes++;
    return copy(record);
  },
  async update({ where, data }) {
    if (state.failNextUpdate) { state.failNextUpdate = false; throw new Error("Mock database write failed"); }
    const previous = await this.findFirst({ where });
    if (!previous) throw new KnownRequestError("P2025");
    await this.updateMany({ where, data });
    return this.findFirst({ where });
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
    if (name === "@prisma/client") return { Prisma: { PrismaClientKnownRequestError: KnownRequestError } };
    if (name === "@/lib/whatsapp-server") return {
      ...realServer,
      canUseWhatsappSender: () => state.allowed,
      whatsappConfig: () => state.configured ? fakeConfig : null,
      whatsappDailyLimit: () => 30,
      whatsappSession: async (_config, method = "GET") => { state.sessionCalls.push(method); return copy(state.session); },
      reserveWhatsappEvent: async (...args) => state.forceReservation ?? realServer.reserveWhatsappEvent(...args),
      sendWhatsappMessage: async (config, id, recipient, message) => {
        assert.deepEqual(config, fakeConfig);
        state.sends.push({ id, recipient, message });
        if (state.beforeSend) { const hook = state.beforeSend; state.beforeSend = null; hook(); }
        return copy(state.result);
      },
    };
    if (name === "node:crypto") return crypto;
    if (name === "zod") return require("zod");
    if (name.startsWith("@/")) return load(`src/${name.slice(2)}.ts`);
    if (name.startsWith(".")) return load(path.relative(root, path.resolve(path.dirname(filename), `${name}.ts`)));
    throw new Error(`Unexpected runtime dependency in offline test: ${name}`);
  };
  new vm.Script(`(function(require,module,exports){${compiled}\n})`, { filename }).runInThisContext()(mockRequire, module, module.exports);
  return module.exports;
}

realServer = load("src/lib/whatsapp-server.ts");
const sender = load("src/app/api/outreach/whatsapp/route.ts");
const sessionRoute = load("src/app/api/outreach/whatsapp/session/route.ts");
function reset() {
  state.user = { id: "user:a", role: "ADMIN" }; state.writable = true; state.allowed = true; state.configured = true;
  state.session = { status: "ready" }; state.records.clear(); state.beforeTransaction = null; state.beforeSend = null;
  state.writes = 0; state.sends = []; state.sessionCalls = []; state.forceReservation = null;
  state.result = { status: "sent", providerId: "fake:accepted" }; state.failNextUpdate = false;
}
function lead(id = "lead:a", userId = "user:a", extra = {}) {
  const record = { id, userId, kind: "lead", data: { id: `company:${id}`, name: "Empresa de teste", score: 70, stage: "Novo", whatsapp: "+5511999991234", countryCode: "BR", ...extra } };
  state.records.set(id, copy(record)); return record;
}
function request(url, body, { method = "POST", requestOrigin = origin, raw } = {}) {
  return new Request(`${origin}${url}`, { method, headers: { "content-type": "application/json", ...(requestOrigin ? { origin: requestOrigin } : {}) }, body: method === "GET" || method === "DELETE" ? undefined : raw ?? JSON.stringify(body) });
}
const body = (extra = {}) => ({ leadId: "lead:a", requestId: crypto.randomUUID(), message: "Olá, podemos conversar sobre os pedidos?", ...extra });
const send = (input = body(), options) => sender.POST(request("/api/outreach/whatsapp", input, options));
const session = (method = "GET", options) => sessionRoute[method](request("/api/outreach/whatsapp/session", {}, { ...options, method }));
async function status(result, code, label) {
  const response = await result;
  assert.equal(response.status, code, `${label}: ${await response.clone().text()}`);
  assert.match(response.headers.get("cache-control"), /private, no-store/, "Sensitive session and send responses must not be cached.");
  assert(!(await response.clone().text()).includes(fakeConfig.secret), "Bridge secret must not appear in an API response.");
  return response;
}
let passed = 0;
const failures = [];
async function test(name, run) {
  reset();
  try { await run(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error instanceof Error ? error.message : error}`); }
}

await test("Authentication and origin protect send, connect and disconnect", async () => {
  state.user = null;
  await status(send(), 401, "Anonymous send");
  for (const method of ["GET", "POST", "DELETE"]) await status(session(method), 401, `Anonymous ${method}`);
  state.user = { id: "user:a", role: "ADMIN" };
  for (const requestOrigin of [null, "https://foreign.test"]) {
    await status(send(body(), { requestOrigin }), 403, "Invalid send origin");
    await status(session("POST", { requestOrigin }), 403, "Invalid connect origin");
    await status(session("DELETE", { requestOrigin }), 403, "Invalid disconnect origin");
  }
  assert.equal(state.sends.length, 0); assert.equal(state.sessionCalls.length, 0);
});
await test("Read-only accounts and unauthorized senders cannot control the shared account", async () => {
  state.writable = false;
  await status(send(), 402, "Read-only send");
  await status(session("POST"), 402, "Read-only connect");
  await status(session("DELETE"), 402, "Read-only disconnect");
  state.writable = true; state.allowed = false;
  await status(send(), 403, "Sender authorization");
  for (const method of ["GET", "POST", "DELETE"]) await status(session(method), 403, `Sender authorization ${method}`);
  assert.equal(state.sends.length, 0); assert.equal(state.sessionCalls.length, 0);
});
await test("Missing bridge configuration is explicit and never sends", async () => {
  state.configured = false;
  await status(send(), 503, "No bridge configuration");
  const response = await status(session(), 200, "Unconfigured session");
  assert.deepEqual(await response.json(), { configured: false, status: "disconnected" });
  assert.equal(state.sends.length, 0); assert.equal(state.sessionCalls.length, 0);
});
await test("Strict input validation rejects malformed and oversized payloads and recipient injection", async () => {
  lead();
  await status(send(null, { raw: "{" }), 400, "Malformed JSON");
  await status(send(null, { raw: "x".repeat(30001) }), 413, "Oversized body");
  await status(send(body({ requestId: "invalid" })), 400, "Invalid request ID");
  await status(send(body({ message: " " })), 400, "Empty message");
  await status(send(body({ message: "x".repeat(4097) })), 400, "Oversized message");
  await status(send(body({ recipient: "+5511888888888" })), 400, "Recipient injection");
  await status(send(body({ followUpAt: "invalid" })), 400, "Invalid follow-up date");
  await status(send(body({ followUpAt: "2020-01-01T00:00:00.000Z" })), 400, "Past follow-up date");
  assert.equal(state.sends.length, 0); assert.equal(state.writes, 0);
});
await test("Lead ownership and DNC/closed/terminal states prevent sending", async () => {
  lead("lead:b", "user:b");
  await status(send(body({ leadId: "lead:b" })), 404, "Foreign lead");
  for (const extra of [{ doNotContact: true }, { stage: "Ganho" }, { stage: "Perdido" }, { businessStatus: "CLOSED_PERMANENTLY" }, { businessStatus: "CLOSED_TEMPORARILY" }]) {
    lead("lead:a", "user:a", extra);
    await status(send(), 409, `Blocked ${JSON.stringify(extra)}`);
  }
  assert.equal(state.sends.length, 0); assert.equal(state.writes, 0);
});
await test("Invalid recipients and disconnected sessions do not reserve or transmit", async () => {
  for (const whatsapp of [undefined, "javascript:alert(1)", "https://wa.link/abc123", "123"]) {
    lead("lead:a", "user:a", { whatsapp });
    await status(send(), 400, "Invalid or indirect recipient");
  }
  lead(); state.session = { status: "disconnected" };
  await status(send(), 409, "Disconnected sender");
  assert.equal(state.sends.length, 0); assert.equal(state.writes, 0);
});
await test("Successful send preserves recent lead edits and creates one follow-up", async () => {
  lead();
  state.beforeSend = () => { lead("lead:a", "user:a", { stage: "Negociação", confirmedNeed: "Atualização feita enquanto enviava" }); };
  const input = body({ followUpAt: new Date(Date.now() + 86400000).toISOString() });
  const response = await status(send(input), 201, "Accepted send");
  const result = await response.json();
  assert.equal(result.status, "sent"); assert.equal(result.providerId, "fake:accepted");
  assert.deepEqual(state.sends.map((item) => item.recipient), ["5511999991234"]);
  const latest = state.records.get("lead:a").data;
  assert.equal(latest.stage, "Negociação"); assert.equal(latest.confirmedNeed, "Atualização feita enquanto enviava"); assert(latest.contactAt);
  const events = [...state.records.values()].filter((item) => item.kind === "event");
  assert.equal(events.length, 2);
  assert.equal(events.find((item) => item.data.outreach)?.data.outreach.status, "sent");
  assert.equal(events.find((item) => !item.data.outreach)?.data.date, input.followUpAt);
});
await test("Replays return stored outcomes and changed-body keys conflict without another send", async () => {
  lead(); const input = body();
  await status(send(input), 201, "First attempt");
  const writes = state.writes;
  const replay = await status(send(input), 200, "Replay");
  assert.equal((await replay.json()).duplicate, true);
  await status(send({ ...input, message: "Outra mensagem" }), 409, "Changed message");
  lead("lead:second");
  await status(send({ ...input, leadId: "lead:second" }), 409, "Changed lead");
  assert.equal(state.sends.length, 1); assert.equal(state.writes, writes);
});
await test("Unknown and failed sends do not mark the lead contacted or schedule follow-up", async () => {
  for (const result of [{ status: "unknown", error: "Mock timeout" }, { status: "failed", error: "Mock failure" }]) {
    reset(); lead(); state.result = result;
    const input = body({ followUpAt: new Date(Date.now() + 86400000).toISOString() });
    await status(send(input), result.status === "unknown" ? 202 : 422, "Unconfirmed outcome");
    assert.equal(state.records.get("lead:a").data.stage, "Novo");
    assert.equal(state.records.get("lead:a").data.contactAt, undefined);
    assert.equal([...state.records.values()].filter((item) => item.kind === "event").length, 1);
    await status(send(input), 200, "Unconfirmed replay");
    assert.equal(state.sends.length, 1);
  }
});
await test("Quota and concurrently blocked/changed recipients fail before transport", async () => {
  lead();
  for (let index = 0; index < 30; index++) state.records.set(`quota:${index}`, {
    id: `quota:${index}`, userId: "user:a", kind: "event", createdAt: new Date().toISOString(),
    data: { outreach: { channel: "whatsapp", status: "failed" } },
  });
  await status(send(), 429, "Quota exhausted");
  assert.equal(state.sends.length, 0);
  for (const extra of [{ doNotContact: true }, { businessStatus: "CLOSED_PERMANENTLY" }, { whatsapp: "+5511988881234" }]) {
    reset(); lead(); state.beforeTransaction = () => { lead("lead:a", "user:a", extra); };
    await status(send(), 409, "Changed lead during reservation");
    assert.equal(state.sends.length, 0); assert.equal(state.writes, 0);
  }
});
await test("Post-send database failures remain uncertain and cannot automatically resend", async () => {
  lead(); state.beforeSend = () => { state.failNextUpdate = true; };
  const input = body();
  await status(send(input), 202, "Final persistence failure");
  assert.equal(state.sends.length, 1);
  const history = [...state.records.values()].find((item) => item.kind === "event");
  assert.equal(history.data.outreach.status, "pending");
  assert.equal(state.records.get("lead:a").data.stage, "Novo");
  await status(send(input), 200, "Pending replay");
  assert.equal(state.sends.length, 1, "Uncertain persistence must retain duplicate protection.");
});
await test("Session handlers relay connection state without exposing bridge credentials", async () => {
  state.session = { status: "qr", qrDataUrl: "data:image/png;base64,ZmFrZQ==" };
  const response = await status(session(), 200, "QR session");
  assert.equal((await response.json()).configured, true);
  await status(session("POST"), 200, "Connect");
  state.session = { status: "disconnected" };
  await status(session("DELETE"), 200, "Disconnect");
  assert.deepEqual(state.sessionCalls, ["GET", "POST", "DELETE"]);
});

assert.equal(failures.length, 0, `${failures.length} offline WhatsApp API scenario(s) failed: ${failures.join("; ")}`);
console.log(`Offline WhatsApp API checks passed: ${passed} scenarios. Real handlers/schemas and reservation helper; mocked auth, billing, Prisma and transport. No HTTP, account connection or real messages.`);
