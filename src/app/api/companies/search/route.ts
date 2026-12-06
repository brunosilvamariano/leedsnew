import { currentUser } from "@/lib/access";
import { canWrite } from "@/lib/billing";
import { prisma } from "@/lib/prisma";
import { NextRequest, NextResponse } from "next/server";
import { searchGooglePlaces, sweepGooglePlaces } from "@/lib/google-places";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A varredura completa consulta várias partes da cidade e lê centenas de sites.
export const maxDuration = 300;

/**
 * Cota mensal de chamadas ao Google, somando todos os usuários (a cota grátis do Google é por projeto).
 * Padrão 900: abaixo das 1.000 chamadas grátis por mês do Text Search Enterprise.
 */
function monthlyKey() {
  return "places-calls:" + new Date().toISOString().slice(0, 7);
}

async function monthlyUsage() {
  const key = monthlyKey();
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: "places-calls:", not: key } } });
  const row = await prisma.rateLimit.upsert({ where: { key }, create: { key, count: 0, lastRequest: BigInt(Date.now()) }, update: {} });
  const cap = Number(process.env.PLACES_MONTHLY_CALL_LIMIT || 900);
  return { key, used: row.count, cap, remaining: Math.max(0, cap - row.count) };
}

async function addMonthlyCalls(key: string, calls: number) {
  if (calls > 0) await prisma.rateLimit.update({ where: { key }, data: { count: { increment: calls }, lastRequest: BigInt(Date.now()) } });
}

/** Cota diária por usuário (buscas ou varreduras). Devolve false quando já acabou. */
async function takeDaily(prefix: string, userId: string, cap: number) {
  const key = `${prefix}:${userId}:${new Date().toISOString().slice(0, 10)}`;
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: `${prefix}:${userId}:`, not: key } } });
  await prisma.rateLimit.upsert({ where: { key }, create: { key, count: 0, lastRequest: BigInt(Date.now()) }, update: {} });
  const quota = await prisma.rateLimit.updateMany({ where: { key, count: { lt: cap } }, data: { count: { increment: 1 }, lastRequest: BigInt(Date.now()) } });
  return quota.count > 0;
}

export async function GET(request: NextRequest) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ok:false,message:"Entre para pesquisar."},{status:401});
  // A busca consome cota paga; links de outros sites não podem dispará-la com o cookie do usuário.
  if (request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ok:false,message:"Origem inválida."},{status:403});
  if (!await canWrite(user)) return NextResponse.json({ok:false,message:"Ative sua assinatura em Meu plano para pesquisar."},{status:402});
  const params = request.nextUrl.searchParams;
  const query = params.get("q")?.trim() ?? "";
  const mode = params.get("mode") === "sweep" ? "sweep" : "search";
  const countryCode = params.get("country")?.trim().toUpperCase() || "BR";
  const countryName = params.get("countryName")?.trim() || "Brasil";
  const region = (params.get("region") || params.get("state"))?.trim() || undefined;
  const city = params.get("city")?.trim() || undefined;
  const requestedLimit = Number(params.get("limit") || 60);
  const limit = Number.isFinite(requestedLimit) ? Math.min(60, Math.max(1, requestedLimit)) : 60;

  if (!query) return NextResponse.json({ ok: false, code: "QUERY_REQUIRED", message: "Digite um nicho, atividade ou empresa para pesquisar." }, { status: 400 });
  if (!process.env.GOOGLE_PLACES_API_KEY) return NextResponse.json({ ok: false, code: "GOOGLE_PLACES_API_KEY_NOT_CONFIGURED", message: "A busca real exige GOOGLE_PLACES_API_KEY no arquivo .env." }, { status: 503 });
  if (mode === "sweep" && !city) return NextResponse.json({ ok: false, code: "CITY_REQUIRED", message: "Escolha uma cidade para a varredura completa." }, { status: 400 });

  let budgetKey = "";
  try {
    const budget = await monthlyUsage();
    budgetKey = budget.key;
    // Busca simples usa até 3 chamadas; a varredura precisa de pelo menos ~10 para valer a pena.
    const needed = mode === "sweep" ? 10 : 3;
    if (budget.remaining < needed) {
      return NextResponse.json({ ok: false, code: "MONTHLY_BUDGET", message: `A cota grátis deste mês acabou (${budget.used} de ${budget.cap} chamadas). Ela volta no dia 1º.` }, { status: 429 });
    }

    if (mode === "sweep") {
      if (!await takeDaily("sweep", user.id, Number(process.env.SWEEP_DAILY_LIMIT || 3))) {
        return NextResponse.json({ ok: false, message: "Você atingiu o limite diário de varreduras completas. Tente amanhã." }, { status: 429 });
      }
      // "contabilidade, contador, escritório contábil": cada variação é buscada em todas as partes da cidade.
      const queries = [...new Set(query.split(/[,;\n]/).map((item) => item.trim()).filter(Boolean))].slice(0, 4);
      const maxCalls = Math.min(budget.remaining, Number(process.env.SWEEP_MAX_CALLS || 90));
      const startedAt = Date.now();
      const result = await sweepGooglePlaces({ queries, countryCode, countryName, region, city: city!, maxCalls });
      await addMonthlyCalls(budget.key, result.calls);
      const durationMs = Date.now() - startedAt;
      const notes = [
        result.stoppedByError ? "o Google recusou parte das consultas" : "",
        result.stoppedByBudget ? "parou no limite de chamadas desta varredura" : "",
        result.stoppedByLimit ? "parou no máximo de 300 empresas" : "",
        result.saturatedCells ? `${result.saturatedCells} parte(s) da cidade ainda tinham mais resultados` : "",
      ].filter(Boolean);
      return NextResponse.json({
        ok: true,
        mode: "live",
        companies: result.companies,
        meta: {
          mode: "sweep",
          resultCount: result.companies.length,
          pagesFetched: result.calls,
          maxPerQuery: 300,
          durationMs,
          source: "Google Places (New) · varredura completa",
          calls: result.calls,
          cells: result.cells,
          monthlyUsed: budget.used + result.calls,
          monthlyCap: budget.cap,
        },
        message: `Varredura completa: ${result.companies.length} empresas em ${result.cells} partes da cidade, com ${result.calls} chamadas (${budget.used + result.calls} de ${budget.cap} grátis usadas no mês).${notes.length ? ` Atenção: ${notes.join("; ")}.` : ""}`,
      });
    }

    if (!await takeDaily("places", user.id, Number(process.env.SEARCH_DAILY_LIMIT || 20))) {
      return NextResponse.json({ok:false,message:"Você atingiu a cota diária de buscas. Tente amanhã."},{status:429});
    }
    const startedAt = Date.now();
    const { companies, pagesFetched } = await searchGooglePlaces({ query, countryCode, countryName, region, city, limit });
    await addMonthlyCalls(budget.key, pagesFetched);
    const durationMs = Date.now() - startedAt;
    return NextResponse.json({
      ok: true,
      mode: "live",
      companies,
      meta: { mode: "search", resultCount: companies.length, pagesFetched, maxPerQuery: 60, durationMs, source: "Google Places (New)", calls: pagesFetched, monthlyUsed: budget.used + pagesFetched, monthlyCap: budget.cap },
      message: companies.length === 60
        ? `Primeiros 60 resultados reais consultados em ${pagesFetched} páginas.`
        : `${companies.length} empresas reais retornadas em ${pagesFetched} página${pagesFetched === 1 ? "" : "s"}.`,
    });
  } catch (error) {
    console.error("Places search failed", error);
    // A consulta que falhou pode ter sido cobrada: conta uma chamada para não passar da cota grátis.
    if (budgetKey) await addMonthlyCalls(budgetKey, 1).catch(() => {});
    const rawMessage = error instanceof Error ? error.message : "";
    let code = "PROVIDER_ERROR";
    let message = "Não foi possível concluir a consulta ao vivo agora.";
    if (rawMessage.includes("SWEEP_AREA_NOT_FOUND")) { code = "SWEEP_AREA_NOT_FOUND"; message = "Não encontrei os limites desta cidade no Google. Tente a busca simples."; }
    else if (rawMessage.includes("GOOGLE_PLACES_403")) { code = "GOOGLE_PLACES_FORBIDDEN"; message = "O Google recusou a consulta. Verifique Places API (New), faturamento e restrições da chave."; }
    else if (rawMessage.includes("GOOGLE_PLACES_400")) { code = "GOOGLE_PLACES_BAD_REQUEST"; message = "O Google rejeitou algum parâmetro da consulta. Tente uma busca mais simples."; }
    else if (rawMessage.includes("GOOGLE_PLACES_429")) { code = "GOOGLE_PLACES_RATE_LIMIT"; message = "O limite temporário da Places API foi atingido. Aguarde alguns instantes e tente novamente."; }
    return NextResponse.json({ ok: false, code, message }, { status: 502 });
  }
}
