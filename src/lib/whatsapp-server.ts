import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";

export type WhatsappBridgeConfig = {
  url: string;
  secret: string;
  cloud?: boolean;
};
export type WhatsappSession = {
  status: "disconnected" | "qr" | "connecting" | "ready" | "error";
  qrDataUrl?: string;
  account?: string;
  error?: string;
};
export type WhatsappSendResult = {
  status: "sent" | "failed" | "unknown";
  providerId?: string;
  error?: string;
};

export function whatsappConfig(): WhatsappBridgeConfig | null {
  if (process.env.WHATSAPP_MODE === "cloud" || process.env.VERCEL === "1") {
    return process.env.DATABASE_URL && process.env.BETTER_AUTH_SECRET
      ? { url: "", secret: "", cloud: true }
      : null;
  }
  const secret = process.env.WHATSAPP_BRIDGE_SECRET?.trim();
  if (!secret || secret.length < 32) return null;
  try {
    const url = new URL(
      process.env.WHATSAPP_BRIDGE_URL || "http://127.0.0.1:3210",
    );
    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      return null;
    return { url: url.origin, secret };
  } catch {
    return null;
  }
}

export function canUseWhatsappSender(user: {
  id: string;
  role: string;
  email?: string;
}) {
  return (
    user.role === "ADMIN" ||
    (process.env.WHATSAPP_ALLOWED_USER_IDS || "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean)
      .includes(user.id) ||
    Boolean(
      user.email &&
      (process.env.WHATSAPP_ALLOWED_USER_EMAILS || "")
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean)
        .includes(user.email.toLowerCase()),
    )
  );
}

export function whatsappDailyLimit() {
  const configured = Number(process.env.WHATSAPP_DAILY_LIMIT || 30);
  return Number.isInteger(configured) && configured > 0
    ? Math.min(configured, 100)
    : 30;
}

export const whatsappEventId = (userId: string, requestId: string) =>
  `wa_${createHash("sha256").update(`${userId}:${requestId}`).digest("hex")}`;
export const whatsappFingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function reserveWhatsappEvent(
  tx: Prisma.TransactionClient,
  userId: string,
  eventId: string,
  data: Prisma.InputJsonValue,
  dailyLimit: number,
  today: Date,
  leadCheck?: { id: string; validate: (data: Prisma.JsonValue) => boolean },
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('bizpeek-whatsapp'), hashtext(${userId}))`;
  const existing = await tx.workspaceRecord.findFirst({
    where: { id: eventId, userId, kind: "event" },
  });
  if (existing) return "duplicate" as const;
  if (leadCheck) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext(${leadCheck.id}))`;
    const lead = await tx.workspaceRecord.findFirst({
      where: { id: leadCheck.id, userId, kind: "lead" },
    });
    if (!lead || !leadCheck.validate(lead.data)) return "blocked" as const;
  }
  const count = await tx.workspaceRecord.count({
    where: {
      userId,
      kind: "event",
      createdAt: { gte: today },
      data: { path: ["outreach", "channel"], equals: "whatsapp" },
    },
  });
  if (count >= dailyLimit) return "limit" as const;
  await tx.workspaceRecord.create({
    data: { id: eventId, userId, kind: "event", data },
  });
  return "created" as const;
}

export async function whatsappSession(
  config: WhatsappBridgeConfig,
  method: "GET" | "POST" | "DELETE" = "GET",
  fetcher: typeof fetch = fetch,
): Promise<WhatsappSession> {
  if (config.cloud) {
    try {
      return await (await import("./whatsapp-cloud")).cloudSession(method);
    } catch {
      return {
        status: "error",
        error:
          "Não foi possível consultar o serviço online. Aguarde a conclusão da publicação.",
      };
    }
  }
  try {
    const response = await fetcher(`${config.url}/session`, {
      method,
      headers: { Authorization: `Bearer ${config.secret}` },
      cache: "no-store",
      signal: AbortSignal.timeout(method === "DELETE" ? 20000 : 10000),
    });
    if (!response.ok)
      return {
        status: "error",
        error:
          "Não foi possível acessar a conexão local do WhatsApp. Confira o serviço e a chave de conexão.",
      };
    const data = (await response.json()) as WhatsappSession;
    if (
      !["disconnected", "qr", "connecting", "ready", "error"].includes(
        data.status,
      )
    )
      return {
        status: "error",
        error: "O serviço local retornou uma resposta inválida.",
      };
    return {
      status: data.status,
      ...(data.qrDataUrl &&
      /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data.qrDataUrl) &&
      data.qrDataUrl.length < 200000
        ? { qrDataUrl: data.qrDataUrl }
        : {}),
      ...(typeof data.account === "string" &&
      /^\+?[\d\s-]{7,25}$/.test(data.account)
        ? { account: data.account }
        : {}),
      ...(data.error
        ? {
            error:
              "A conexão local do WhatsApp encontrou um problema. Confira se o navegador está instalado e tente reconectar.",
          }
        : {}),
    };
  } catch {
    return {
      status: "error",
      error:
        "O serviço local do WhatsApp não está disponível. Inicie a conexão local para usar o envio pelo sistema.",
    };
  }
}

/** A successful Web send is not delivery/read confirmation. Never automatically retry. */
export async function sendWhatsappMessage(
  config: WhatsappBridgeConfig,
  requestId: string,
  to: string,
  message: string,
  fetcher: typeof fetch = fetch,
): Promise<WhatsappSendResult> {
  if (config.cloud) {
    try {
      return await (
        await import("./whatsapp-cloud")
      ).cloudSend(requestId, to, message);
    } catch {
      return {
        status: "unknown",
        error:
          "Não foi possível confirmar o envio online. Confira a conversa antes de reenviar.",
      };
    }
  }
  try {
    const response = await fetcher(`${config.url}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.secret}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(40000),
      body: JSON.stringify({ requestId, to, message }),
    });
    const data = (await response.json()) as {
      status?: string;
      providerId?: string;
    };
    if (
      response.ok &&
      data.status === "sent" &&
      typeof data.providerId === "string" &&
      data.providerId.length <= 1000
    )
      return { status: "sent", providerId: data.providerId };
    if (
      data.status === "failed" ||
      [400, 401, 403, 404, 413, 422, 429, 503].includes(response.status)
    )
      return {
        status: "failed",
        error:
          "O WhatsApp não aceitou a mensagem. Confira o número e a conexão antes de um novo envio.",
      };
    return {
      status: "unknown",
      error:
        "O resultado do envio não pôde ser confirmado. Confira a conversa no WhatsApp antes de tentar novamente.",
    };
  } catch {
    return {
      status: "unknown",
      error:
        "O resultado do envio não pôde ser confirmado. Confira a conversa no WhatsApp antes de tentar novamente.",
    };
  }
}
