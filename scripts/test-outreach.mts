// Offline only. No real database or outbound requests.
import assert from "node:assert/strict";
import type { Prisma } from "@prisma/client";
import { buildProspectMessage, buildWhatsappUrl, getWhatsappTarget, isOutreachBlocked, normalizeWhatsappNumber } from "../src/lib/outreach.ts";
import { canUseWhatsappSender, reserveWhatsappEvent, sendWhatsappMessage, whatsappConfig, whatsappDailyLimit, whatsappEventId, whatsappFingerprint, whatsappSession } from "../src/lib/whatsapp-server.ts";
import { defaultProspectProfile } from "../src/lib/prospect-qualification.ts";
import type { Company } from "../src/data/companies.ts";

assert.equal(normalizeWhatsappNumber("(11) 99999-1234", "BR"), "5511999991234");
assert.equal(normalizeWhatsappNumber("(11) 3333-1234"), "551133331234");
assert.equal(normalizeWhatsappNumber("+351 912 345 678", "PT"), "351912345678");
assert.equal(normalizeWhatsappNumber("00351 912 345 678", "PT"), "351912345678");
assert.equal(normalizeWhatsappNumber("912345678", "PT"), null);
for (const invalid of ["11999991234 ramal 2", "5511111111111", "00000000000", "123"]) assert.equal(normalizeWhatsappNumber(invalid), null);
assert.equal(getWhatsappTarget({ whatsapp: "https://wa.me/351912345678", countryCode: "PT" })?.digits, "351912345678");
assert.equal(getWhatsappTarget({ whatsapp: "https://api.whatsapp.com/send?phone=5511999991234" })?.confirmed, true);
assert.equal(getWhatsappTarget({ phone: "11999991234" })?.confirmed, false);
assert.equal(getWhatsappTarget({ whatsapp: "javascript:alert(1)" }), null);
assert.equal(getWhatsappTarget({ whatsapp: "https://evil.example/5511999991234" }), null);
assert.equal(getWhatsappTarget({ whatsapp: "https://wa.link/abc123" })?.url, "https://wa.link/abc123");
assert.equal(getWhatsappTarget({ whatsapp: "https://wa.link/abc123" })?.digits, "");
assert.equal(getWhatsappTarget({ whatsapp: "https://wa.link.evil.example/abc123" }), null);
const message = "Olá! orçamento & serviço?\nPode conversar?";
assert.equal(new URL(buildWhatsappUrl({ whatsapp: "+5511999991234" }, message)!).searchParams.get("text"), message);
assert.equal(buildWhatsappUrl({}, "oi"), null);
const draft = buildProspectMessage({ name: "Exemplo", city: "São Paulo" } as Company, defaultProspectProfile, "Bruno");
assert.match(draft, /não está informado na fonte/);
assert.doesNotMatch(draft, /vocês não têm site|garant|perdendo clientes/i);
for (const blocked of [{ doNotContact: true }, { stage: "Ganho" }, { stage: "Perdido" }, { businessStatus: "CLOSED_TEMPORARILY" }, { businessStatus: "CLOSED_PERMANENTLY" }]) assert.equal(isOutreachBlocked(blocked), true);
assert.equal(isOutreachBlocked({ stage: "Novo", businessStatus: "OPERATIONAL" }), false);

const config = { url: "http://127.0.0.1:3210", secret: "mock-only-012345678901234567890123456789" };
let calls = 0;
const fakeFetch = (fn: (url: string, init?: RequestInit) => Promise<Response> | Response) => (async (url: string | URL | Request, init?: RequestInit) => { calls++; return fn(String(url), init); }) as typeof fetch;
assert.deepEqual(await whatsappSession(config, "GET", fakeFetch((url, init) => {
  assert.equal(url, `${config.url}/session`);
  assert.equal(init?.method, "GET");
  assert.equal((init?.headers as Record<string, string>).Authorization, `Bearer ${config.secret}`);
  return Response.json({ status: "disconnected" });
})), { status: "disconnected" });
assert.equal((await whatsappSession(config, "POST", fakeFetch(() => Response.json({ status: "qr", qrDataUrl: "data:image/png;base64,YWJj" })))).status, "qr");
assert.equal((await whatsappSession(config, "GET", fakeFetch(() => { throw new Error("offline"); }))).status, "error");
assert.deepEqual(await sendWhatsappMessage(config, "request-1", "5511999991234", message, fakeFetch((url, init) => {
  assert.equal(url, `${config.url}/messages`);
  assert.deepEqual(JSON.parse(String(init?.body)), { requestId: "request-1", to: "5511999991234", message });
  return Response.json({ status: "sent", providerId: "mock-id" }, { status: 201 });
})), { status: "sent", providerId: "mock-id" });
assert.equal((await sendWhatsappMessage(config, "request-2", "5511999991234", message, fakeFetch(() => Response.json({ status: "failed" }, { status: 422 })))).status, "failed");
calls = 0;
assert.equal((await sendWhatsappMessage(config, "request-3", "5511999991234", message, fakeFetch(() => { throw new Error("timeout"); }))).status, "unknown");
assert.equal(calls, 1, "Uncertain sends must not retry automatically");
assert.equal((await sendWhatsappMessage(config, "request-4", "5511999991234", message, fakeFetch(() => Response.json({ status: "unknown" }, { status: 202 })))).status, "unknown");

const oldEnv = { ...process.env };
try {
  delete process.env.WHATSAPP_BRIDGE_SECRET; assert.equal(whatsappConfig(), null);
  process.env.WHATSAPP_BRIDGE_SECRET = config.secret;
  process.env.WHATSAPP_BRIDGE_URL = "http://127.0.0.1:3210"; assert.deepEqual(whatsappConfig(), config);
  process.env.WHATSAPP_BRIDGE_URL = "https://evil.example"; assert.equal(whatsappConfig(), null);
  process.env.WHATSAPP_BRIDGE_URL = "http://127.0.0.1:3210/other"; assert.equal(whatsappConfig(), null);
  process.env.WHATSAPP_ALLOWED_USER_IDS = "owner, user-2";
  process.env.WHATSAPP_ALLOWED_USER_EMAILS = "owner@example.com";
  assert.equal(canUseWhatsappSender({ id: "owner", role: "USER" }), true);
  assert.equal(canUseWhatsappSender({ id: "stranger", role: "USER", email: "Owner@Example.com" }), true);
  assert.equal(canUseWhatsappSender({ id: "stranger", role: "USER" }), false);
  assert.equal(canUseWhatsappSender({ id: "admin", role: "ADMIN" }), true);
  delete process.env.WHATSAPP_DAILY_LIMIT; assert.equal(whatsappDailyLimit(), 30);
  process.env.WHATSAPP_DAILY_LIMIT = "1000"; assert.equal(whatsappDailyLimit(), 100);
  process.env.WHATSAPP_DAILY_LIMIT = "broken"; assert.equal(whatsappDailyLimit(), 30);
} finally { process.env = oldEnv; }

// Transactional fake models advisory locks, quota serialization and fresh lead validation.
const saved = new Map<string, unknown>();
let queue = Promise.resolve();
let freshLead: Prisma.JsonValue = { stage: "Novo", doNotContact: false };
async function transactionReserve(id: string, limit: number, validateLead = false) {
  let unlock = () => {}; let locked = false; let locks = 0;
  const tx = {
    $executeRaw: async () => {
      locks++;
      if (locked) return; // Second lock is the lead lock in this transaction.
      const previous = queue;
      queue = new Promise<void>((resolve) => { unlock = resolve; });
      await previous; locked = true;
    },
    workspaceRecord: {
      findFirst: async ({ where }: { where: { id: string; kind: string } }) => { assert.equal(locked, true); if (where.kind === "lead") { assert.equal(locks, 2); return { data: freshLead }; } return saved.get(where.id) || null; },
      count: async () => { assert.equal(locked, true); return saved.size; },
      create: async ({ data }: { data: { id: string } }) => { assert.equal(locked, true); assert.equal(saved.has(data.id), false); saved.set(data.id, data); return data; },
    },
  } as unknown as Prisma.TransactionClient;
  try { return await reserveWhatsappEvent(tx, "owner", id, { outreach: { channel: "whatsapp", status: "pending" } }, limit, new Date(), validateLead ? { id: "lead-1", validate: (data) => !isOutreachBlocked(data as { doNotContact?: boolean; stage?: string }) } : undefined); }
  finally { unlock(); }
}
const eventId = whatsappEventId("owner", "request-1");
assert.equal(eventId, whatsappEventId("owner", "request-1"));
assert.notEqual(eventId, whatsappEventId("other", "request-1"));
assert.notEqual(whatsappFingerprint({ message: "one" }), whatsappFingerprint({ message: "two" }));
assert.deepEqual(await Promise.all([transactionReserve(eventId, 1), transactionReserve(eventId, 1)]), ["created", "duplicate"]);
assert.equal(saved.size, 1);
assert.equal(await transactionReserve("another-request", 1), "limit");
saved.clear();
assert.deepEqual(await Promise.all([transactionReserve("one", 1), transactionReserve("two", 1)]), ["created", "limit"]);
saved.clear();
for (const blocked of [{ doNotContact: true }, { businessStatus: "CLOSED_TEMPORARILY" }, { businessStatus: "CLOSED_PERMANENTLY" }, { stage: "Ganho" }, { stage: "Perdido" }]) {
  freshLead = blocked;
  assert.equal(await transactionReserve("blocked-request", 30, true), "blocked");
  assert.equal(saved.size, 0, "Blocked leads create no provider reservation");
}
console.log("WhatsApp: normalização, rascunhos, conexão simulada, falhas, autorização, bloqueios, idempotência e reserva serializada aprovados. Nenhum envio real realizado.");
