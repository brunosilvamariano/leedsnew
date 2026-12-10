import { prisma } from "./prisma";
import type { WhatsappSession, WhatsappSendResult } from "./whatsapp-server";

type Runtime = {
  wanted: boolean;
  status: WhatsappSession["status"];
  qr: string | null;
  qrAt: Date | null;
  account: string | null;
  error: string | null;
  heartbeat: Date | null;
};
export async function cloudSession(
  method: "GET" | "POST" | "DELETE",
): Promise<WhatsappSession> {
  if (method === "POST")
    await prisma.$executeRaw`UPDATE "WhatsappRuntime" SET "wanted"=true, "generation"="generation"+1, "status"='connecting', "error"=NULL, "qr"=NULL WHERE "id"='primary' AND (NOT "wanted" OR "status" IN ('error','disconnected'))`;
  if (method === "DELETE")
    await prisma.$executeRaw`UPDATE "WhatsappRuntime" SET "wanted"=false, "generation"="generation"+1, "status"='connecting', "qr"=NULL, "error"=NULL WHERE "id"='primary'`;
  const [row] = await prisma.$queryRaw<
    Runtime[]
  >`SELECT * FROM "WhatsappRuntime" WHERE "id"='primary'`;
  if (!row)
    return {
      status: "error",
      error: "A conexão online ainda está sendo preparada.",
    };
  if (!row.heartbeat || Date.now() - new Date(row.heartbeat).getTime() > 45000)
    return {
      status: "error",
      error:
        "O serviço online do WhatsApp está iniciando ou indisponível. Aguarde e atualize o status.",
    };
  const freshQr =
    row.qr && row.qrAt && Date.now() - new Date(row.qrAt).getTime() < 65000;
  return {
    status: row.status === "qr" && !freshQr ? "connecting" : row.status,
    ...(freshQr ? { qrDataUrl: row.qr! } : {}),
    ...(row.account ? { account: row.account } : {}),
    ...(row.error ? { error: row.error } : {}),
  };
}

export async function cloudSend(
  id: string,
  to: string,
  message: string,
): Promise<WhatsappSendResult> {
  await prisma.$executeRaw`INSERT INTO "WhatsappOutbox" ("id","recipient","message") VALUES (${id},${to},${message}) ON CONFLICT ("id") DO NOTHING`;
  for (let n = 0; n < 48; n++) {
    const [job] = await prisma.$queryRaw<
      {
        state: string;
        providerId: string | null;
        recipient: string;
        message: string;
      }[]
    >`SELECT "state","providerId","recipient","message" FROM "WhatsappOutbox" WHERE "id"=${id}`;
    if (!job || job.recipient !== to || job.message !== message)
      return {
        status: "failed",
        error: "Solicitação de envio inconsistente. Confira o histórico.",
      };
    if (job.state === "sent" && job.providerId)
      return { status: "sent", providerId: job.providerId };
    if (job.state === "failed")
      return {
        status: "failed",
        error: "O WhatsApp não aceitou o envio. Confira o número e a conexão.",
      };
    if (job.state === "unknown")
      return {
        status: "unknown",
        error: "Confira a conversa no WhatsApp antes de tentar outra mensagem.",
      };
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const cancelled =
    await prisma.$executeRaw`UPDATE "WhatsappOutbox" SET "state"='failed', "finishedAt"=NOW() WHERE "id"=${id} AND "state"='pending'`;
  return cancelled
    ? {
        status: "failed",
        error: "O serviço não iniciou o envio a tempo. Confira a conexão.",
      }
    : {
        status: "unknown",
        error:
          "O envio está sem confirmação. Confira a conversa antes de tentar novamente.",
      };
}
