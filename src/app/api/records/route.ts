import { canWrite } from "@/lib/billing";
import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { currentUser, validOrigin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { stages } from "@/lib/crm-types";
import { daySchema, paymentPlanSchema } from "@/lib/payment-plan";

const MAX_RECORDS_PER_USER = 20000;
const SEARCH_HISTORY_LIMIT = 100;
const text = z.string().max(10000);
const company = z
  .object({
    id: z.string().min(1).max(300),
    name: z.string().min(1).max(200),
    score: z.number().min(0).max(100),
    stage: z.enum(stages).optional(),
    value: z.number().min(0).max(1e12).optional(),
    contactAt: z.iso.datetime().optional(),
    paymentPlan: paymentPlanSchema.optional(),
    decisionMaker: z.string().trim().max(200).optional(),
    confirmedNeed: z.string().trim().max(2000).optional(),
    budget: z.string().trim().max(300).optional(),
    timing: z.string().trim().max(300).optional(),
    lossReason: z.string().trim().max(1000).optional(),
    doNotContact: z.boolean().optional(),
    whatsappOptIn: z.boolean().optional(),
    whatsappConsentNote: z.string().trim().max(1000).optional(),
    website: z.string().max(2000).optional(),
    whatsapp: z.string().max(300).optional(),
    phone: z.string().max(100).optional(),
    email: z.string().max(320).optional(),
    countryCode: z.string().max(2).optional(),
  })
  .passthrough();
const schemas = {
  lead: company,
  favorite: company,
  note: z.object({
    title: z.string().min(1).max(200),
    content: text,
    category: z.string().max(80),
    color: z.enum(["violet", "mint", "peach", "blue", "rose"]),
    pinned: z.boolean(),
    date: daySchema.optional(),
    repeatYearly: z.boolean().optional(),
  }),
  event: z.object({
    title: z.string().min(1).max(200),
    date: z.iso.datetime(),
    leadId: z.string().max(300),
    detail: text,
    done: z.boolean(),
    type: z.enum(["Ligação", "WhatsApp", "Reunião", "Follow-up", "Proposta"]),
  }),
  search: z
    .object({
      id: z.string(),
      createdAt: z.iso.datetime(),
      query: z.string().max(200),
      companies: z.array(company).max(60),
    })
    .passthrough(),
};
export async function GET() {
  const user = await currentUser();
  if (!user)
    return NextResponse.json(
      { error: "Entre para continuar." },
      { status: 401 },
    );
  return NextResponse.json(
    await prisma.workspaceRecord.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" },
    }),
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
export async function POST(request: Request) {
  const user = await currentUser();
  if (!user)
    return NextResponse.json(
      { error: "Entre para continuar." },
      { status: 401 },
    );
  if (!(await canWrite(user)))
    return NextResponse.json(
      {
        error: "Ative sua assinatura para salvar alterações. Acesse Meu plano.",
      },
      { status: 402 },
    );
  if (!validOrigin(request))
    return NextResponse.json({ error: "Origem inválida." }, { status: 403 });
  try {
    const raw = await request.text();
    if (raw.length > 350000)
      return NextResponse.json(
        { error: "Registro muito grande." },
        { status: 413 },
      );
    const body = z
      .object({
        id: z.string().max(300).optional(),
        kind: z.enum(["lead", "favorite", "note", "event", "search"]),
        data: z.unknown(),
      })
      .parse(JSON.parse(raw));
    const data = schemas[body.kind].parse(body.data) as Prisma.InputJsonValue;
    const previous = body.id
      ? await prisma.workspaceRecord.findFirst({
          where: { id: body.id, userId: user.id, kind: body.kind },
        })
      : null;
    if (body.id && !previous)
      return NextResponse.json(
        { error: "Registro não encontrado." },
        { status: 404 },
      );
    if (
      body.kind === "event" &&
      (previous?.data as { outreach?: unknown })?.outreach
    )
      return NextResponse.json(
        {
          error:
            "O histórico de mensagens é preservado. Crie uma nova atividade para complementar.",
        },
        { status: 409 },
      );
    const recordCompletedContact = async () => {
      if (body.kind !== "event") return;
      const event = data as { done: boolean; leadId: string };
      if (
        !event.done ||
        !event.leadId ||
        (previous?.data as { done?: boolean })?.done
      )
        return;
      const lead = await prisma.workspaceRecord.findFirst({
        where: { id: event.leadId, userId: user.id, kind: "lead" },
      });
      if (lead) {
        const d = lead.data as Record<string, Prisma.JsonValue>;
        await prisma.workspaceRecord.updateMany({
          where: { id: lead.id, userId: user.id },
          data: {
            data: {
              ...d,
              contactAt: new Date().toISOString(),
              stage: !d.stage || d.stage === "Novo" ? "Contatado" : d.stage,
            } as Prisma.InputJsonValue,
          },
        });
      }
    };
    if (body.kind === "event") {
      const leadId = (data as { leadId: string }).leadId;
      if (
        leadId &&
        !(await prisma.workspaceRecord.findFirst({
          where: { userId: user.id, id: leadId, kind: "lead" },
        }))
      )
        return NextResponse.json(
          { error: "Lead não encontrado." },
          { status: 404 },
        );
    }
    if (body.id) {
      const result = await prisma.workspaceRecord.updateMany({
        where: { id: body.id, userId: user.id, kind: body.kind },
        data: { data },
      });
      if (!result.count)
        return NextResponse.json(
          { error: "Registro não encontrado." },
          { status: 404 },
        );
      await recordCompletedContact();
      const updated = await prisma.workspaceRecord.findFirst({
        where: { id: body.id, userId: user.id },
      });
      return NextResponse.json(updated);
    }
    if (
      (await prisma.workspaceRecord.count({ where: { userId: user.id } })) >=
      MAX_RECORDS_PER_USER
    )
      return NextResponse.json(
        { error: "Limite de registros atingido. Exclua itens antigos." },
        { status: 409 },
      );
    const created = await prisma.workspaceRecord.create({
      data: { userId: user.id, kind: body.kind, data },
    });
    if (body.kind === "search") {
      // Cada busca guarda até 60 empresas; sem limite o histórico cresce sem fim
      // e é carregado inteiro em toda página.
      const stale = await prisma.workspaceRecord.findMany({
        where: { userId: user.id, kind: "search" },
        orderBy: { createdAt: "desc" },
        skip: SEARCH_HISTORY_LIMIT,
        select: { id: true },
      });
      if (stale.length)
        await prisma.workspaceRecord.deleteMany({
          where: { userId: user.id, id: { in: stale.map((r) => r.id) } },
        });
    }
    await recordCompletedContact();
    return NextResponse.json(created, { status: 201 });
  } catch {
    return NextResponse.json(
      {
        error: "Não foi possível salvar. Confira os campos e tente novamente.",
      },
      { status: 400 },
    );
  }
}
export async function DELETE(request: Request) {
  const user = await currentUser();
  if (!user)
    return NextResponse.json(
      { error: "Entre para continuar." },
      { status: 401 },
    );
  if (!(await canWrite(user)))
    return NextResponse.json(
      {
        error: "Ative sua assinatura para salvar alterações. Acesse Meu plano.",
      },
      { status: 402 },
    );
  if (!validOrigin(request))
    return NextResponse.json({ error: "Origem inválida." }, { status: 403 });
  const id = new URL(request.url).searchParams.get("id") || "";
  const existing = await prisma.workspaceRecord.findFirst({
    where: { id, userId: user.id },
  });
  if (
    existing?.kind === "event" &&
    (existing.data as { outreach?: unknown })?.outreach
  )
    return NextResponse.json(
      {
        error:
          "O histórico de mensagens é preservado para evitar envios duplicados.",
      },
      { status: 409 },
    );
  if (existing?.kind === "prospect-profile")
    return NextResponse.json(
      { error: "Atualize seu perfil em Configurações." },
      { status: 409 },
    );
  const result = await prisma.workspaceRecord.deleteMany({
    where: { id, userId: user.id },
  });
  if (result.count) {
    // Compromissos de um lead excluído continuam na agenda, sem o vínculo;
    // caso contrário não poderiam mais ser editados ("Lead não encontrado").
    const linked = await prisma.workspaceRecord.findMany({
      where: {
        userId: user.id,
        kind: "event",
        data: { path: ["leadId"], equals: id },
      },
    });
    for (const event of linked)
      await prisma.workspaceRecord.updateMany({
        where: { id: event.id, userId: user.id },
        data: {
          data: {
            ...(event.data as Record<string, Prisma.JsonValue>),
            leadId: "",
          } as Prisma.InputJsonValue,
        },
      });
  }
  return NextResponse.json(
    { ok: Boolean(result.count) },
    { status: result.count ? 200 : 404 },
  );
}
