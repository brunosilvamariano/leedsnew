import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { currentUser, validOrigin } from "@/lib/access";
import { canWrite } from "@/lib/billing";
import { prisma } from "@/lib/prisma";
import { getWhatsappTarget, isOutreachBlocked } from "@/lib/outreach";
import {
  canUseWhatsappSender,
  reserveWhatsappEvent,
  sendWhatsappMessage,
  whatsappConfig,
  whatsappDailyLimit,
  whatsappEventId,
  whatsappFingerprint,
  whatsappSession,
} from "@/lib/whatsapp-server";

const inputSchema = z
  .object({
    leadId: z.string().min(1).max(300),
    requestId: z.uuid(),
    message: z.string().trim().min(1).max(4096),
    followUpAt: z.iso.datetime().optional(),
  })
  .strict();
export const maxDuration = 60;
const json = (data: unknown, status = 200) =>
  NextResponse.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return json({ error: "Entre para continuar." }, 401);
  if (!validOrigin(request)) return json({ error: "Origem inválida." }, 403);
  if (!(await canWrite(user)))
    return json({ error: "Ative sua assinatura em Meu plano." }, 402);
  if (!canUseWhatsappSender(user))
    return json(
      {
        error:
          "O envio pela conta WhatsApp está restrito aos usuários autorizados.",
      },
      403,
    );
  const config = whatsappConfig();
  if (!config)
    return json(
      {
        error:
          "Configure a conexão local do WhatsApp para enviar pelo sistema. Você ainda pode abrir o WhatsApp com a mensagem preparada.",
      },
      503,
    );
  const raw = await request.text();
  if (raw.length > 30000) return json({ error: "Mensagem muito grande." }, 413);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return json({ error: "Mensagem inválida." }, 400);
  }
  const input = inputSchema.safeParse(parsed);
  if (!input.success)
    return json(
      { error: "Confira o lead e o texto da mensagem (até 4096 caracteres)." },
      400,
    );
  const body = input.data;
  const lead = await prisma.workspaceRecord.findFirst({
    where: { id: body.leadId, userId: user.id, kind: "lead" },
  });
  if (!lead) return json({ error: "Lead não encontrado." }, 404);
  const data = lead.data as Record<string, Prisma.JsonValue>;
  const eventId = whatsappEventId(user.id, body.requestId);
  const fingerprint = whatsappFingerprint(body);
  const existingResult = async () => {
    const previous = await prisma.workspaceRecord.findFirst({
      where: { id: eventId, userId: user.id, kind: "event" },
    });
    if (!previous) return null;
    const saved = previous.data as Record<string, Prisma.JsonValue>;
    const outreach = saved.outreach as
      Record<string, Prisma.JsonValue> | undefined;
    if (saved.leadId !== lead.id || outreach?.fingerprint !== fingerprint)
      return json(
        {
          error:
            "Esse identificador já foi usado para outra mensagem. Revise a conversa antes de criar um novo envio.",
        },
        409,
      );
    return json({
      status: outreach?.status || "unknown",
      eventId,
      providerId: outreach?.providerId,
      duplicate: true,
    });
  };
  const existing = await existingResult();
  if (existing) return existing;
  if (body.followUpAt && new Date(body.followUpAt).getTime() <= Date.now())
    return json(
      { error: "Escolha uma data futura para o próximo contato." },
      400,
    );
  if (data.doNotContact === true)
    return json(
      { error: "Este lead está marcado para não receber contato." },
      409,
    );
  if (
    ["CLOSED_TEMPORARILY", "CLOSED_PERMANENTLY"].includes(
      String(data.businessStatus),
    )
  )
    return json(
      {
        error:
          "A fonte informa que a empresa está fechada. Confirme a reabertura antes de entrar em contato.",
      },
      409,
    );
  if (
    ["Ganho", "Perdido", "won", "lost", "closed"].includes(String(data.stage))
  )
    return json(
      {
        error:
          "Este lead está encerrado. Revise a etapa antes de fazer um novo contato.",
      },
      409,
    );
  const target = getWhatsappTarget({
    whatsapp: typeof data.whatsapp === "string" ? data.whatsapp : undefined,
    whatsappLikely:
      typeof data.whatsappLikely === "string" ? data.whatsappLikely : undefined,
    phone: typeof data.phone === "string" ? data.phone : undefined,
    countryCode:
      typeof data.countryCode === "string" ? data.countryCode : undefined,
  });
  if (!target?.digits)
    return json(
      {
        error:
          "Informe um número válido com código do país. Links curtos podem ser abertos manualmente no WhatsApp.",
      },
      400,
    );
  if ((await whatsappSession(config)).status !== "ready")
    return json(
      {
        error:
          "Conecte seu WhatsApp pelo QR Code antes de enviar pelo sistema.",
      },
      409,
    );
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const date = new Date().toISOString();
  const event = {
    title: `WhatsApp para ${String(data.name).slice(0, 170)}`,
    date,
    leadId: lead.id,
    detail: body.message,
    done: false,
    type: "WhatsApp",
    outreach: {
      channel: "whatsapp",
      status: "pending",
      requestId: body.requestId,
      fingerprint,
      recipient: target.digits,
      recipientSnapshot: {
        whatsapp: data.whatsapp ?? null,
        whatsappLikely: data.whatsappLikely ?? null,
        phone: data.phone ?? null,
        countryCode: data.countryCode ?? null,
      },
      ...(body.followUpAt ? { followUpAt: body.followUpAt } : {}),
    },
  };
  try {
    const reservation = await prisma.$transaction((tx) =>
      reserveWhatsappEvent(
        tx,
        user.id,
        eventId,
        event,
        whatsappDailyLimit(),
        today,
        {
          id: lead.id,
          validate: (current) => {
            const latest = current as Record<string, Prisma.JsonValue>;
            if (isOutreachBlocked(latest)) return false;
            return (
              getWhatsappTarget({
                whatsapp:
                  typeof latest.whatsapp === "string"
                    ? latest.whatsapp
                    : undefined,
                whatsappLikely:
                  typeof latest.whatsappLikely === "string"
                    ? latest.whatsappLikely
                    : undefined,
                phone:
                  typeof latest.phone === "string" ? latest.phone : undefined,
                countryCode:
                  typeof latest.countryCode === "string"
                    ? latest.countryCode
                    : undefined,
              })?.digits === target.digits
            );
          },
        },
      ),
    );
    if (reservation === "blocked")
      return json(
        {
          error:
            "O lead ou o destinatário mudou durante a revisão. Atualize os dados antes de enviar.",
        },
        409,
      );
    if (reservation === "limit")
      return json(
        {
          error: `O limite de ${whatsappDailyLimit()} tentativas pelo sistema por dia foi atingido.`,
        },
        429,
      );
    if (reservation === "duplicate")
      return (
        (await existingResult()) ||
        json({ error: "A mensagem já está em processamento." }, 409)
      );
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return (
        (await existingResult()) ||
        json(
          {
            error:
              "A mensagem já está em processamento. Atualize o histórico antes de tentar novamente.",
          },
          409,
        )
      );
    }
    return json(
      {
        error:
          "Não foi possível registrar o envio. Nenhuma mensagem foi enviada.",
      },
      503,
    );
  }
  const result = await sendWhatsappMessage(
    config,
    eventId,
    target.digits,
    body.message,
  );
  const completed = {
    ...event,
    done: result.status === "sent",
    outreach: { ...event.outreach, ...result },
  };
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${user.id}), hashtext(${lead.id}))`;
      if (config.cloud && result.status === "unknown") {
        const saved = await tx.workspaceRecord.findFirst({
          where: { id: eventId, userId: user.id, kind: "event" },
        });
        const observed = (
          saved?.data as { outreach?: { status?: string; providerId?: string } }
        )?.outreach;
        if (observed?.status === "sent" || observed?.status === "failed") {
          Object.assign(result, {
            status: observed.status,
            ...(observed.providerId ? { providerId: observed.providerId } : {}),
          });
          completed.done = observed.status === "sent";
          completed.outreach = { ...event.outreach, ...result };
        }
      }
      await tx.workspaceRecord.update({
        where: { id: eventId },
        data: { data: completed },
      });
      if (result.status === "sent") {
        // Merge the latest lead instead of overwriting edits made during the provider request.
        const current = await tx.workspaceRecord.findFirst({
          where: { id: lead.id, userId: user.id, kind: "lead" },
        });
        if (current) {
          const latest = current.data as Record<string, Prisma.JsonValue>;
          await tx.workspaceRecord.update({
            where: { id: lead.id },
            data: {
              data: {
                ...latest,
                contactAt: date,
                stage:
                  !latest.stage || latest.stage === "Novo"
                    ? "Contatado"
                    : latest.stage,
              } as Prisma.InputJsonValue,
            },
          });
          if (body.followUpAt && !config.cloud)
            await tx.workspaceRecord.create({
              data: {
                id: `${eventId}_followup`,
                userId: user.id,
                kind: "event",
                data: {
                  title: `Retomar conversa com ${String(latest.name).slice(0, 150)}`,
                  date: body.followUpAt,
                  leadId: lead.id,
                  detail: "Acompanhamento da mensagem enviada pelo WhatsApp.",
                  done: false,
                  type: "Follow-up",
                },
              },
            });
        }
      }
    });
  } catch {
    // The provider may already have accepted it. Keep the deterministic pending record and forbid automatic resends.
    return json(
      {
        status: "unknown",
        eventId,
        error:
          "Não foi possível confirmar o registro final. Confira a conversa no WhatsApp antes de qualquer novo envio.",
        ...(body.followUpAt
          ? {
              followupError:
                "Não foi possível confirmar o agendamento. Confira sua agenda.",
            }
          : {}),
      },
      202,
    );
  }
  return json(
    { ...result, eventId },
    result.status === "sent" ? 201 : result.status === "unknown" ? 202 : 422,
  );
}
