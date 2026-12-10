import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const fingerprint = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const timeout = (promise, ms = 25000) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("operation-timeout")), ms); })]).finally(() => clearTimeout(timer));
};

function chromePath(explicit) {
  const candidates = [explicit, process.env.WHATSAPP_BROWSER_PATH,
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, "Google/Chrome/Application/chrome.exe"),
    process.env["PROGRAMFILES(X86)"] && path.join(process.env["PROGRAMFILES(X86)"], "Microsoft/Edge/Application/msedge.exe"),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Google/Chrome/Application/chrome.exe"),
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate));
}

async function defaultClient({ dataDir, browserPath }) {
  const executablePath = chromePath(browserPath);
  if (!executablePath) throw new Error("browser-not-installed");
  const { default: wwebjs } = await import("whatsapp-web.js");
  return new wwebjs.Client({
    authStrategy: new wwebjs.LocalAuth({ clientId: "bizpeek", dataPath: path.join(dataDir, "auth") }),
    puppeteer: { headless: true, executablePath },
    webVersionCache: { type: "local", path: path.join(dataDir, "cache") },
    takeoverOnConflict: false, deviceName: "BizPeek", authTimeoutMs: 60000, qrMaxRetries: 5,
  });
}

/** Local outbound-only bridge. Tests inject a fake client and never contact WhatsApp. */
export async function createBridge(options = {}) {
  const secret = options.secret || process.env.WHATSAPP_BRIDGE_SECRET || "";
  if (secret.trim().length < 32) throw new Error("Defina WHATSAPP_BRIDGE_SECRET com pelo menos 32 caracteres aleatórios.");
  const dataDir = path.resolve(options.dataDir || process.env.WHATSAPP_BRIDGE_DATA_DIR || path.join(root, ".data"));
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const claimsPath = path.join(dataDir, "claims.json");
  let claims = {};
  try {
    const content = await readFile(claimsPath, "utf8");
    const parsed = JSON.parse(content);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length > 10000) throw new Error("invalid-claims-file");
    claims = parsed;
    for (const item of Object.values(claims)) {
      if (!item || typeof item !== "object" || !["pending", "unknown", "sent", "failed"].includes(item.status)) throw new Error("invalid-claim");
      if (item.status === "pending") item.status = "unknown";
    }
  } catch (error) { if (error.code !== "ENOENT") throw new Error("Não foi possível ler o histórico de proteção contra duplicidade. Preserve o arquivo claims.json e confira o armazenamento."); }
  const persist = async () => {
    const temporary = `${claimsPath}.tmp`;
    await writeFile(temporary, JSON.stringify(claims), { mode: 0o600 });
    await rename(temporary, claimsPath);
  };
  await persist();
  let session = { status: "disconnected" };
  let client = null;
  let connectionPromise = null;
  let connectionGeneration = 0;
  let messageQueue = Promise.resolve();
  let busy = false;
  let queued = 0;
  const clientFactory = options.clientFactory || defaultClient;
  const qrRenderer = options.qrRenderer || (async (value) => { const { default: qrcode } = await import("qrcode"); return qrcode.toDataURL(value, { width: 300, margin: 2 }); });
  const connect = async () => {
    if (connectionPromise || ["ready", "qr", "connecting"].includes(session.status)) return session;
    session = { status: "connecting" };
    const generation = ++connectionGeneration;
    connectionPromise = (async () => {
      if (client) await timeout(client.destroy(), 10000).catch(() => {});
      const current = await clientFactory({ dataDir, browserPath: options.browserPath });
      if (generation !== connectionGeneration) { await current.destroy().catch(() => {}); return; }
      client = current;
      current.on("qr", (qr) => { void qrRenderer(qr).then((qrDataUrl) => { if (client === current && session.status !== "ready") session = { status: "qr", qrDataUrl }; }).catch(() => { if (client === current) session = { status: "error", error: "Falha ao preparar QR Code." }; }); });
      current.on("authenticated", () => { if (client === current) session = { status: "connecting" }; });
      current.on("ready", () => {
        if (client !== current) return;
        const account = String(current.info?.wid?.user || "");
        session = { status: "ready", ...(/^\d{7,15}$/.test(account) ? { account: `+${account}` } : {}) };
      });
      current.on("auth_failure", () => { if (client === current) session = { status: "error", error: "Falha de autenticação. Desconecte e conecte novamente." }; });
      current.on("disconnected", () => { if (client === current) session = { status: "disconnected" }; });
      // No incoming message listeners or conversation synchronization.
      await timeout(current.initialize(), 180000);
    })().catch(async () => {
      if (generation === connectionGeneration) {
        const failed = client; client = null;
        session = { status: "error", error: "Não foi possível conectar. Confira o Chrome/Edge instalado e a conexão com a internet." };
        if (failed) await timeout(failed.destroy(), 10000).catch(() => {});
      }
    }).finally(() => { if (generation === connectionGeneration) connectionPromise = null; });
    return session;
  };
  const reply = (res, status, value) => { res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }); res.end(JSON.stringify(value)); };
  const readBody = async (req) => {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 30000) throw new Error("too-large"); chunks.push(chunk); }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  };
  const send = async (body) => {
    const key = body.requestId;
    const hash = fingerprint({ to: body.to, message: body.message });
    const previous = claims[key];
    if (previous) {
      if (previous.fingerprint !== hash) return { code: 409, data: { status: "failed", error: "Identificador já usado para outra mensagem." } };
      return { code: previous.status === "sent" ? 200 : previous.status === "failed" ? 422 : 202, data: { status: previous.status === "pending" ? "unknown" : previous.status, ...(previous.providerId ? { providerId: previous.providerId } : {}), duplicate: true } };
    }
    if (session.status !== "ready" || !client) return { code: 503, data: { status: "failed", error: "WhatsApp desconectado." } };
    // Bounded durable cache: only old terminal claims may expire. Pending/unknown are retained.
    const cutoff = Date.now() - 30 * 86400000;
    for (const [id, entry] of Object.entries(claims)) if (["sent", "failed"].includes(entry.status) && entry.at < cutoff) delete claims[id];
    if (Object.keys(claims).length >= 10000) return { code: 429, data: { status: "failed", error: "Histórico local cheio. Confira o serviço antes de enviar." } };
    claims[key] = { fingerprint: hash, status: "pending", at: Date.now() };
    await persist(); // Claim is durable before a possible outbound side effect.
    busy = true;
    let result;
    try {
      const current = client;
      const registered = await timeout(current.isRegisteredUser(`${body.to}@c.us`), options.timeoutMs);
      if (!registered) result = { status: "failed", error: "Número não encontrado no WhatsApp." };
      else {
        const sent = await timeout(current.sendMessage(`${body.to}@c.us`, body.message, { sendSeen: false }), options.timeoutMs);
        const providerId = sent?.id?._serialized;
        result = typeof providerId === "string" && providerId.length <= 1000 ? { status: "sent", providerId } : { status: "unknown" };
      }
    } catch { result = { status: "unknown", error: "Resultado não confirmado. Confira a conversa antes de reenviar." }; }
    finally { busy = false; }
    claims[key] = { ...claims[key], ...result };
    try { await persist(); } catch { return { code: 202, data: { status: "unknown", error: "Falha ao confirmar registro local. Confira a conversa antes de reenviar." } }; }
    return { code: result.status === "sent" ? 201 : result.status === "failed" ? 422 : 202, data: result };
  };
  const server = http.createServer(async (req, res) => {
    try {
      // No CORS: only the authenticated Next.js server calls this loopback service.
      if (req.headers.origin) return reply(res, 403, { error: "Origem não permitida." });
      const expected = Buffer.from(`Bearer ${secret}`);
      const actual = Buffer.from(req.headers.authorization || "");
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return reply(res, 401, { error: "Não autorizado." });
      const requestUrl = new URL(req.url, "http://127.0.0.1");
      if (requestUrl.pathname === "/session" && req.method === "GET") return reply(res, 200, session);
      if (requestUrl.pathname === "/session" && req.method === "POST") return reply(res, 200, await connect());
      if (requestUrl.pathname === "/session" && req.method === "DELETE") {
        if (busy || queued || session.status === "connecting") return reply(res, 409, { error: "Aguarde a conexão ou envio atual antes de desconectar." });
        const current = client; client = null;
        connectionGeneration++; connectionPromise = null;
        let logoutFailed = false;
        if (current) {
          try { await timeout(current.logout(), 15000); } catch { logoutFailed = true; }
          finally { await timeout(current.destroy(), 10000).catch(() => {}); }
        }
        session = logoutFailed ? { status: "error", error: "Não foi possível confirmar a desconexão. Confira os aparelhos conectados no celular." } : { status: "disconnected" };
        return reply(res, 200, session);
      }
      if (requestUrl.pathname === "/messages" && req.method === "POST") {
        if (!req.headers["content-type"]?.startsWith("application/json")) return reply(res, 400, { status: "failed", error: "Envie JSON." });
        const body = await readBody(req);
        if (!body || typeof body.requestId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(body.requestId) || typeof body.to !== "string" || !/^[1-9]\d{7,14}$/.test(body.to) || typeof body.message !== "string" || !body.message.trim() || body.message.length > 4096) return reply(res, 400, { status: "failed", error: "Confira destinatário e mensagem." });
        if (queued >= 20) return reply(res, 429, { status: "failed", error: "Aguarde os envios em andamento." });
        queued++;
        const job = messageQueue.then(() => send(body));
        messageQueue = job.catch(() => {});
        try { const result = await job; return reply(res, result.code, result.data); }
        finally { queued--; }
      }
      return reply(res, 404, { error: "Rota não encontrada." });
    } catch (error) {
      const invalid = error instanceof SyntaxError || error.message === "too-large";
      return reply(res, error.message === "too-large" ? 413 : invalid ? 400 : 500, { status: invalid ? "failed" : "unknown", error: "Não foi possível concluir a operação. Confira a conexão antes de tentar novamente." });
    }
  });
  server.requestTimeout = 45000;
  server.headersTimeout = 10000;
  return {
    server,
    async close() {
      await messageQueue;
      connectionGeneration++; connectionPromise = null;
      const current = client; client = null;
      if (current) await timeout(current.destroy(), 10000).catch(() => {}); // Keep LocalAuth for next launch.
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const port = Number(process.env.WHATSAPP_BRIDGE_PORT || 3210);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Porta inválida.");
    const bridge = await createBridge();
    bridge.server.on("error", () => { console.error("Não foi possível iniciar a conexão local. Confira a porta e o armazenamento."); process.exitCode = 1; });
    bridge.server.listen(port, "127.0.0.1", () => console.log(`Conexão local BizPeek disponível em 127.0.0.1:${port}. Conecte pelo QR Code no sistema.`));
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { void bridge.close().finally(() => process.exit()); });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
