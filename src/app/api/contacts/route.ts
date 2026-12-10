import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { currentUser, validOrigin } from "@/lib/access";
import { canWrite } from "@/lib/billing";
import { prisma } from "@/lib/prisma";
export async function POST(request: Request) {
  const user = await currentUser();
  if (!user)
    return NextResponse.json(
      { error: "Entre para continuar." },
      { status: 401 },
    );
  if (!validOrigin(request))
    return NextResponse.json({ error: "Origem inválida." }, { status: 403 });
  if (!(await canWrite(user)))
    return NextResponse.json(
      { error: "Ative sua assinatura em Meu plano." },
      { status: 402 },
    );
  const raw = await request.text();
  if (raw.length > 12000)
    return NextResponse.json(
      { error: "Mensagem muito grande." },
      { status: 413 },
    );
  const parsed = z
    .object({
      leadId: z.string().min(1).max(300),
      requestId: z.uuid().optional(),
      channel: z
        .enum(["WhatsApp", "Ligação", "Follow-up"])
        .default("Follow-up"),
      message: z.string().trim().max(4000).default(""),
      followUpAt: z.iso.datetime().optional(),
    })
    .safeParse(
      await Promise.resolve()
        .then(() => JSON.parse(raw))
        .catch(() => null),
    );
  if (!parsed.success)
    return NextResponse.json(
      { error: "Confira o lead, a mensagem e a data." },
      { status: 400 },
    );
  const body = parsed.data;
  if (body.followUpAt && new Date(body.followUpAt).getTime() <= Date.now())
    return NextResponse.json(
      { error: "Escolha uma data futura para o retorno." },
      { status: 400 },
    );
  const lead = await prisma.workspaceRecord.findFirst({
    where: { id: body.leadId, userId: user.id, kind: "lead" },
  });
  if (!lead)
    return NextResponse.json(
      { error: "Lead não encontrado." },
      { status: 404 },
    );
  const data = lead.data as Record<string, Prisma.JsonValue>,
    date = new Date().toISOString();
  if (
    data.doNotContact ||
    data.stage === "Ganho" ||
    data.stage === "Perdido" ||
    data.businessStatus === "CLOSED_PERMANENTLY" ||
    data.businessStatus === "CLOSED_TEMPORARILY"
  )
    return NextResponse.json(
      {
        error:
          "Este lead está fora da fila de prospecção. Revise a situação antes de registrar uma abordagem.",
      },
      { status: 409 },
    );
  const key = createHash("sha256")
    .update(`${user.id}:${body.leadId}:${body.requestId ?? randomUUID()}`)
    .digest("hex");
  const eventId = `contact:${key}`;
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${user.id}), hashtext(${body.leadId}))`;
    if (
      await tx.workspaceRecord.findFirst({
        where: { id: eventId, userId: user.id },
      })
    )
      return;
    const fresh = await tx.workspaceRecord.findFirst({
      where: { id: lead.id, userId: user.id, kind: "lead" },
    });
    if (!fresh) return { error: "Lead não encontrado.", status: 404 };
    const current = fresh.data as Record<string, Prisma.JsonValue>;
    if (
      current.doNotContact ||
      current.stage === "Ganho" ||
      current.stage === "Perdido" ||
      current.businessStatus === "CLOSED_PERMANENTLY" ||
      current.businessStatus === "CLOSED_TEMPORARILY"
    )
      return { error: "Lead fora da prospecção.", status: 409 };
    await tx.workspaceRecord.updateMany({
      where: { id: lead.id, userId: user.id },
      data: {
        data: {
          ...current,
          contactAt: date,
          stage:
            !current.stage || current.stage === "Novo"
              ? "Contatado"
              : current.stage,
        } as Prisma.InputJsonValue,
      },
    });
    await tx.workspaceRecord.create({
      data: {
        id: eventId,
        userId: user.id,
        kind: "event",
        data: {
          title: `Contato com ${String(data.name)}`,
          date,
          leadId: lead.id,
          detail: body.message || "Contato registrado na área de leads.",
          done: true,
          type: body.channel,
          outreach: {
            channel: body.channel,
            status: "manual",
            requestId: body.requestId ?? key,
          },
        },
      },
    });
    if (body.followUpAt)
      await tx.workspaceRecord.create({
        data: {
          id: `followup:${key}`,
          userId: user.id,
          kind: "event",
          data: {
            title: `Retomar conversa com ${String(current.name)}`,
            date: body.followUpAt,
            leadId: lead.id,
            detail:
              "Retorno planejado após a abordagem. Confira se houve resposta antes de retomar.",
            done: false,
            type: "Follow-up",
          },
        },
      });
  });
  if (result?.error)
    return NextResponse.json(
      { error: result.error },
      { status: result.status },
    );
  return NextResponse.json({ ok: true });
}
