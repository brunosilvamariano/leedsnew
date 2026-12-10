import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBridge } from "./server.mjs";

const secret = "offline-test-only-012345678901234567890123456789";
const dataDir = await mkdtemp(path.join(os.tmpdir(), "bizpeek-wa-test-"));
let instances = 0; let sends = 0; let live; let logoutThrows = false;
class FakeClient extends EventEmitter {
  info = { wid: { user: "5511999991234" } };
  async initialize() { this.emit("qr", "fake-qr"); }
  async isRegisteredUser(id) { return !id.startsWith("999"); }
  async sendMessage(to, message, options) {
    assert.match(to, /@c\.us$/); assert.equal(options.sendSeen, false); sends++;
    if (message === "timeout") return new Promise(() => {});
    return { id: { _serialized: `mock-${sends}` } };
  }
  async destroy() { this.destroyed = true; }
  async logout() { if (logoutThrows) throw new Error("offline"); this.emit("disconnected"); }
}
const options = { secret, dataDir, timeoutMs: 25, clientFactory: async () => { instances++; live = new FakeClient(); return live; }, qrRenderer: async () => "data:image/png;base64,YWJj" };
let bridge; let base;
async function start() {
  bridge = await createBridge(options);
  await new Promise((resolve) => bridge.server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${bridge.server.address().port}`;
}
async function request(route, method = "GET", data, headers = {}) {
  const response = await fetch(`${base}${route}`, { method, headers: { Authorization: `Bearer ${secret}`, ...(data ? { "Content-Type": "application/json" } : {}), ...headers }, ...(data ? { body: JSON.stringify(data) } : {}) });
  return { code: response.status, data: await response.json() };
}
const send = (requestId, message = "Olá, equipe!", to = "5511999991234") => request("/messages", "POST", { requestId, to, message });
try {
  await start();
  assert.equal((await request("/session")).data.status, "disconnected");
  assert.equal(instances, 0, "GET must not connect or restore a session");
  assert.equal((await request("/session", "GET", undefined, { Authorization: "Bearer wrong" })).code, 401);
  assert.equal((await request("/session", "GET", undefined, { Origin: "https://evil.example" })).code, 403);
  assert.equal((await send("offline")).code, 503);
  await request("/session", "POST");
  await request("/session", "POST");
  assert.equal(instances, 1);
  assert.equal((await request("/session")).data.status, "qr");
  live.emit("ready");
  const session = (await request("/session")).data;
  assert.equal(session.status, "ready"); assert.equal(session.account, "+5511999991234"); assert.equal(session.qrDataUrl, undefined);
  const [first, second] = await Promise.all([send("same-request"), send("same-request")]);
  assert.equal(first.data.status, "sent"); assert.equal(second.data.status, "sent"); assert.equal(second.data.duplicate, true);
  assert.equal(sends, 1, "Concurrent duplicate requests must invoke WhatsApp only once");
  assert.equal((await send("same-request", "different message")).code, 409);
  assert.equal(sends, 1);
  assert.equal((await send("unregistered", "Olá", "99912345678")).data.status, "failed");
  assert.equal(sends, 1);
  assert.equal((await send("uncertain", "timeout")).data.status, "unknown");
  assert.equal(sends, 2);
  assert.equal((await send("uncertain", "timeout")).data.status, "unknown");
  assert.equal(sends, 2, "Unknown results cannot be resent");
  assert.equal((await send("invalid", "oi", "javascript:alert(1)")).code, 400);
  assert.equal((await send("empty", " ")).code, 400);
  logoutThrows = true;
  const previous = live;
  assert.equal((await request("/session", "DELETE")).data.status, "error");
  assert.equal(previous.destroyed, true, "Failed logout still destroys the browser handle");
  logoutThrows = false;
  await request("/session", "POST");
  assert.equal(instances, 2, "Connection remains recoverable after logout failure");
  await bridge.close(); bridge = null;
  const claimsPath = path.join(dataDir, "claims.json");
  const claims = JSON.parse(await readFile(claimsPath, "utf8"));
  claims.uncertain.status = "pending"; // Model a crash after a durable claim.
  await writeFile(claimsPath, JSON.stringify(claims));
  await start();
  assert.equal((await request("/session")).data.status, "disconnected");
  assert.equal((await send("uncertain", "timeout")).data.status, "unknown");
  assert.equal(sends, 2, "Restart must preserve uncertain claims without retry");
  assert.equal((await send("same-request")).data.status, "sent");
  assert.equal(sends, 2, "Confirmed duplicate remains deduplicated after restart");
  console.log("Bridge WhatsApp: autenticação, QR, isolamento local, fila, deduplicação concorrente, timeout, reinício e recuperação de logout aprovados. Cliente simulado; zero envios reais.");
} finally {
  if (bridge) await bridge.close();
  if (path.dirname(path.resolve(dataDir)) !== path.resolve(os.tmpdir()) || !path.basename(dataDir).startsWith("bizpeek-wa-test-")) throw new Error("Pasta temporária de teste inválida.");
  await rm(dataDir, { recursive: true, force: true });
}
