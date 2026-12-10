import pg from "pg";
import wwebjs from "whatsapp-web.js";
import qrcode from "qrcode";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { sessionStore } from "./session-store.mjs";

if (
  !process.env.DATABASE_URL ||
  !process.env.BETTER_AUTH_SECRET ||
  process.env.BETTER_AUTH_SECRET.length < 32
)
  throw new Error(
    "Banco e chave de autenticação precisam estar configurados no ambiente de produção.",
  );
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 3,
  connectionTimeoutMillis: 10000,
});
pool.on("error", () =>
  console.error("Conexão do banco interrompida; aguardando recuperação."),
);
const workerId = randomUUID();
const dataDir = path.resolve(".data");
await mkdir(dataDir, { recursive: true });
let client = null,
  generation = -1,
  ownsLease = false,
  stopping = false;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timeout = (operation, ms) => {
  let timer;
  return Promise.race([
    operation,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};
const blocked = (d) =>
  d.doNotContact ||
  ["Ganho", "Perdido"].includes(d.stage) ||
  ["CLOSED_PERMANENTLY", "CLOSED_TEMPORARILY"].includes(d.businessStatus);
const sameRecipient = (data, snapshot) =>
  Boolean(snapshot) &&
  ["whatsapp", "whatsappLikely", "phone", "countryCode"].every(
    (key) => (data[key] ?? null) === (snapshot[key] ?? null),
  );
async function status(values) {
  await pool.query(
    'UPDATE "WhatsappRuntime" SET "status"=$1,"qr"=$2,"qrAt"=CASE WHEN $2::text IS NULL THEN NULL ELSE NOW() END,"account"=$3,"error"=$4 WHERE "id"=\'primary\' AND "workerId"=$5 AND "generation"=$6',
    [
      values.status,
      values.qr || null,
      values.account || null,
      values.error || null,
      workerId,
      generation,
    ],
  );
}
async function destroy(logout = false) {
  const current = client;
  client = null;
  if (current) {
    if (logout) await timeout(current.logout(), 15000).catch(() => {});
    await timeout(current.destroy(), 10000).catch(() => {});
  }
  if (logout)
    await pool.query(
      'DELETE FROM "WhatsappSessionArchive" WHERE "id"=\'RemoteAuth-bizpeek\'',
    );
}
async function connect() {
  const activeGeneration = generation;
  const current = new wwebjs.Client({
    authStrategy: new wwebjs.RemoteAuth({
      clientId: "bizpeek",
      dataPath: dataDir,
      store: sessionStore(pool, process.env.BETTER_AUTH_SECRET, dataDir),
      backupSyncIntervalMs: 60000,
    }),
    puppeteer: {
      headless: true,
      executablePath: process.env.WHATSAPP_BROWSER_PATH || "/usr/bin/chromium",
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
      ],
    },
    webVersionCache: { type: "none" },
    authTimeoutMs: 90000,
    qrMaxRetries: 8,
    takeoverOnConflict: false,
    deviceName: "Bizpeek Online",
  });
  client = current;
  const active = () =>
    client === current &&
    generation === activeGeneration &&
    ownsLease &&
    !stopping;
  const safe =
    (fn) =>
    (...args) => {
      if (active())
        void fn(...args).catch(() =>
          console.error("Não foi possível atualizar o estado da conexão."),
        );
    };
  current.on(
    "qr",
    safe(async (qr) =>
      status({
        status: "qr",
        qr: await qrcode.toDataURL(qr, { width: 300, margin: 2 }),
      }),
    ),
  );
  current.on(
    "authenticated",
    safe(async () => status({ status: "connecting" })),
  );
  current.on(
    "ready",
    safe(async () =>
      status({
        status: "ready",
        account: String(current.info?.wid?.user || ""),
      }),
    ),
  );
  current.on(
    "auth_failure",
    safe(async () =>
      status({
        status: "error",
        error:
          "Autenticação não concluída. Clique em conectar para gerar outro QR code.",
      }),
    ),
  );
  current.on(
    "disconnected",
    safe(async () =>
      status({
        status: "error",
        error: "O WhatsApp foi desconectado. Conecte novamente.",
      }),
    ),
  );
  // Não há sincronização de conversas ou listeners de mensagens recebidas.
  void current.initialize().catch(async (error) => {
    if (process.env.NODE_ENV === "test")
      console.error(
        String(error?.message || "Falha ao iniciar navegador").slice(0, 1500),
      );
    if (active())
      await status({
        status: "error",
        error: "Não foi possível iniciar o WhatsApp. Tente conectar novamente.",
      });
  });
}
async function finalize(job, result) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const initial = (
      await db.query(
        'SELECT "userId","data" FROM "WorkspaceRecord" WHERE "id"=$1',
        [job.id],
      )
    ).rows[0];
    if (initial)
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",
        [initial.userId, initial.data.leadId],
      );
    await db.query(
      'UPDATE "WhatsappOutbox" SET "state"=$2,"providerId"=$3,"finishedAt"=NOW() WHERE "id"=$1',
      [job.id, result.status, result.providerId || null],
    );
    const { rows } = await db.query(
      'SELECT * FROM "WorkspaceRecord" WHERE "id"=$1 FOR UPDATE',
      [job.id],
    );
    const event = rows[0];
    if (event) {
      const data = {
        ...event.data,
        done: result.status === "sent",
        outreach: { ...event.data.outreach, ...result },
      };
      await db.query(
        'UPDATE "WorkspaceRecord" SET "data"=$2::jsonb,"updatedAt"=NOW() WHERE "id"=$1',
        [event.id, JSON.stringify(data)],
      );
      if (result.status === "sent") {
        const lead = await db.query(
          'SELECT * FROM "WorkspaceRecord" WHERE "id"=$1 AND "userId"=$2 AND "kind"=\'lead\' FOR UPDATE',
          [event.data.leadId, event.userId],
        );
        if (lead.rows[0]) {
          const latest = lead.rows[0].data;
          await db.query(
            'UPDATE "WorkspaceRecord" SET "data"=$2::jsonb,"updatedAt"=NOW() WHERE "id"=$1',
            [
              lead.rows[0].id,
              JSON.stringify({
                ...latest,
                contactAt: event.data.date,
                stage:
                  !latest.stage || latest.stage === "Novo"
                    ? "Contatado"
                    : latest.stage,
              }),
            ],
          );
          const followUpAt = event.data.outreach?.followUpAt;
          if (followUpAt)
            await db.query(
              'INSERT INTO "WorkspaceRecord" ("id","userId","kind","data","createdAt","updatedAt") VALUES ($1,$2,\'event\',$3::jsonb,NOW(),NOW()) ON CONFLICT ("id") DO NOTHING',
              [
                job.id + "_followup",
                event.userId,
                JSON.stringify({
                  title:
                    "Retomar conversa com " + String(latest.name).slice(0, 150),
                  date: followUpAt,
                  leadId: lead.rows[0].id,
                  detail: "Acompanhamento da mensagem enviada pelo WhatsApp.",
                  done: false,
                  type: "Follow-up",
                }),
              ],
            );
        }
      }
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
async function processJob() {
  const { rows } = await pool.query(
    'UPDATE "WhatsappOutbox" SET "state"=\'claimed\',"claimedAt"=NOW() WHERE "id"=(SELECT "id" FROM "WhatsappOutbox" WHERE "state"=\'pending\' ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *',
  );
  const job = rows[0];
  if (!job) return;
  let result = {
    status: "unknown",
    error: "Confira a conversa no WhatsApp antes de reenviar.",
  };
  try {
    const event = (
      await pool.query('SELECT * FROM "WorkspaceRecord" WHERE "id"=$1', [
        job.id,
      ])
    ).rows[0];
    const lead =
      event &&
      (
        await pool.query(
          'SELECT "data" FROM "WorkspaceRecord" WHERE "id"=$1 AND "userId"=$2 AND "kind"=\'lead\'',
          [event.data.leadId, event.userId],
        )
      ).rows[0];
    const runtime = (
      await pool.query(
        'SELECT "wanted","generation","status","workerId" FROM "WhatsappRuntime" WHERE "id"=\'primary\'',
      )
    ).rows[0];
    if (
      !lead ||
      blocked(lead.data) ||
      !sameRecipient(lead.data, event.data.outreach?.recipientSnapshot) ||
      !runtime.wanted ||
      runtime.generation !== generation ||
      runtime.workerId !== workerId ||
      runtime.status !== "ready" ||
      !client ||
      event.data.outreach?.recipient !== job.recipient ||
      event.data.detail !== job.message
    )
      result = {
        status: "failed",
        error:
          "Lead, número ou conexão mudou antes do envio. Revise a abordagem.",
      };
    else {
      const registered = await timeout(
        client.isRegisteredUser(job.recipient + "@c.us"),
        10000,
      );
      if (!registered)
        result = {
          status: "failed",
          error: "Número não encontrado no WhatsApp.",
        };
      else {
        const latest = (
          await pool.query(
            'SELECT "data" FROM "WorkspaceRecord" WHERE "id"=$1 AND "userId"=$2 AND "kind"=\'lead\'',
            [event.data.leadId, event.userId],
          )
        ).rows[0];
        const freshRuntime = (
          await pool.query(
            'SELECT "wanted","generation","workerId" FROM "WhatsappRuntime" WHERE "id"=\'primary\'',
          )
        ).rows[0];
        if (
          !latest ||
          blocked(latest.data) ||
          !sameRecipient(latest.data, event.data.outreach?.recipientSnapshot) ||
          !freshRuntime.wanted ||
          freshRuntime.generation !== generation ||
          freshRuntime.workerId !== workerId
        )
          result = {
            status: "failed",
            error:
              "O contato mudou durante a revisão. Atualize antes de enviar.",
          };
        else {
          const sent = await timeout(
            client.sendMessage(job.recipient + "@c.us", job.message, {
              sendSeen: false,
            }),
            25000,
          );
          result = sent?.id?._serialized
            ? { status: "sent", providerId: sent.id._serialized }
            : result;
        }
      }
    }
  } catch {
    /* Um envio incerto nunca é repetido automaticamente. */
  }
  await finalize(job, result);
}
process.on("unhandledRejection", () =>
  console.error(
    "Operação assíncrona interrompida; estado será verificado novamente.",
  ),
);
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    stopping = true;
  });
console.log(
  "Bizpeek WhatsApp online iniciado; aguardando comandos autorizados.",
);
while (!stopping) {
  try {
    const { rows } = await pool.query(
      'UPDATE "WhatsappRuntime" SET "workerId"=$1,"leaseUntil"=NOW()+INTERVAL \'90 seconds\',"heartbeat"=NOW() WHERE "id"=\'primary\' AND ("workerId"=$1 OR "leaseUntil" IS NULL OR "leaseUntil"<NOW()) RETURNING *',
      [workerId],
    );
    const row = rows[0];
    if (!row) {
      if (ownsLease) {
        ownsLease = false;
        await destroy();
      }
      await wait(3000);
      continue;
    }
    if (!ownsLease) {
      ownsLease = true;
      const stale = await pool.query(
        'SELECT * FROM "WhatsappOutbox" WHERE "state"=\'claimed\'',
      );
      for (const job of stale.rows)
        await finalize(job, {
          status: "unknown",
          error:
            "Serviço reiniciado durante o envio. Confira a conversa antes de reenviar.",
        });
    }
    if (row.generation !== generation) {
      generation = row.generation;
      await destroy(!row.wanted);
      if (row.wanted) {
        await status({ status: "connecting" });
        await connect();
      } else await status({ status: "disconnected" });
    }
    if (row.wanted && row.status === "ready") await processJob();
  } catch {
    console.error("Serviço aguardando recuperação do banco ou da conexão.");
  }
  await wait(2000);
}
await destroy();
if (ownsLease)
  await pool.query(
    'UPDATE "WhatsappRuntime" SET "leaseUntil"=NOW(),"heartbeat"=NULL WHERE "workerId"=$1',
    [workerId],
  );
await pool.end();
