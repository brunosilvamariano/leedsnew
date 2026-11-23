import { currentUser } from "@/lib/access";
import { canWrite } from "@/lib/billing";
import { prisma } from "@/lib/prisma";
import { inspectWebsite } from "@/lib/website-signals";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Reanalisa o site de uma empresa já encontrada (botão "Reanalisar site").
 * Não consulta o Google Places, então não gasta a cota paga de buscas.
 */
export async function GET(request: NextRequest) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ ok: false, message: "Entre para continuar." }, { status: 401 });
  if (request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ ok: false, message: "Origem inválida." }, { status: 403 });
  if (!(await canWrite(user))) return NextResponse.json({ ok: false, message: "Ative sua assinatura em Meu plano." }, { status: 402 });

  const url = request.nextUrl.searchParams.get("url")?.trim() ?? "";
  const country = request.nextUrl.searchParams.get("country")?.trim().toUpperCase() ?? "";
  if (!/^https?:\/\//i.test(url) || url.length > 2000) return NextResponse.json({ ok: false, message: "Endereço inválido." }, { status: 400 });

  const key = "inspect:" + user.id + ":" + new Date().toISOString().slice(0, 10);
  const cap = Number(process.env.INSPECT_DAILY_LIMIT || 200);
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: "inspect:" + user.id + ":", not: key } } });
  await prisma.rateLimit.upsert({ where: { key }, create: { key, count: 0, lastRequest: BigInt(Date.now()) }, update: {} });
  const quota = await prisma.rateLimit.updateMany({ where: { key, count: { lt: cap } }, data: { count: { increment: 1 }, lastRequest: BigInt(Date.now()) } });
  if (!quota.count) return NextResponse.json({ ok: false, message: "Limite diário de reanálises atingido." }, { status: 429 });

  const signals = await inspectWebsite(url, /^[A-Z]{2}$/.test(country) ? country : undefined);
  return NextResponse.json({ ok: true, signals });
}
