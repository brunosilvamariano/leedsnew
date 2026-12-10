import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
const url = new URL(process.env.TEST_DATABASE_URL || "");
if (
  !["localhost", "127.0.0.1"].includes(url.hostname) ||
  !/^\/bizpeek_prospect_test_[a-z0-9_]+$/.test(url.pathname) ||
  process.env.DATABASE_URL !== url.toString()
)
  throw new Error(
    "Use somente banco local temporário explicitamente separado.",
  );
const db = new PrismaClient();
const browser = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);
assert(browser, "Navegador de testes instalado");
let worker;
try {
  worker = spawn(process.execPath, ["worker.mjs"], {
    cwd: path.resolve("worker/whatsapp"),
    env: { ...process.env, NODE_ENV: "test", WHATSAPP_BROWSER_PATH: browser },
    stdio: ["ignore", "pipe", "pipe"],
  });
  worker.stdout.on("data", () => {});
  worker.stderr.on("data", (chunk) => process.stderr.write(chunk));
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function until(check, label, limit = 120000) {
    const start = Date.now();
    while (Date.now() - start < limit) {
      const r = await check();
      if (r) return r;
      await wait(1000);
    }
    throw new Error(label);
  }
  await until(async () => {
    const [r] =
      await db.$queryRaw`SELECT "heartbeat" FROM "WhatsappRuntime" WHERE "id"='primary'`;
    return r?.heartbeat;
  }, "Worker não iniciou");
  console.log(
    "PASS Worker real assume lease e publica heartbeat no PostgreSQL",
  );
  await db.$executeRaw`UPDATE "WhatsappRuntime" SET "wanted"=true,"generation"="generation"+1,"status"='connecting' WHERE "id"='primary'`;
  const qr = await until(async () => {
    const [r] =
      await db.$queryRaw`SELECT "status","qr","error" FROM "WhatsappRuntime" WHERE "id"='primary'`;
    if (r?.status === "error") throw new Error(r.error);
    return r?.status === "qr" ? r : null;
  }, "QR code real não foi produzido");
  assert.match(qr.qr, /^data:image\/png;base64,/);
  console.log(
    "PASS Chromium e WhatsApp Web reais geram QR code; nenhuma conta conectada",
  );
  await db.$executeRaw`UPDATE "WhatsappRuntime" SET "wanted"=false,"generation"="generation"+1 WHERE "id"='primary'`;
  await until(
    async () => {
      const [r] =
        await db.$queryRaw`SELECT "status","qr" FROM "WhatsappRuntime" WHERE "id"='primary'`;
      return r?.status === "disconnected" && !r.qr;
    },
    "Desconexão não concluiu",
    40000,
  );
  console.log(
    "PASS Desconexão limpa QR e encerra navegador sem enviar mensagens",
  );
  const [{ count }] =
    await db.$queryRaw`SELECT COUNT(*)::integer as count FROM "WhatsappOutbox"`;
  assert.equal(count, 0);
  console.log("PASS Caixa de saída continua vazia; zero envios reais");
} finally {
  worker?.kill();
  if (worker)
    await Promise.race([
      new Promise((resolve) => worker.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 15000)),
    ]);
  await db.$disconnect();
}
