// Confere, com sites reais, o que o BizPeek encontra: Instagram, WhatsApp, e-mail e a análise do site.
// Uso: node --experimental-strip-types scripts/validar-sites.mts PT https://site1.pt https://site2.pt
//      (o primeiro argumento é o país, opcional; ex.: BR, PT, IT)
import { inspectWebsite } from "../src/lib/website-signals.ts";

const args = process.argv.slice(2);
const country = /^[A-Za-z]{2}$/.test(args[0] ?? "") ? args.shift()!.toUpperCase() : undefined;
if (!args.length) {
  console.log("Passe um ou mais links. Ex.: node --experimental-strip-types scripts/validar-sites.mts BR https://avizcontabilidade.com.br/");
  process.exit(1);
}

for (const url of args) {
  const started = Date.now();
  const signals = await inspectWebsite(url, country);
  const site = signals.site;
  console.log(`\n${url}  (${Date.now() - started} ms)`);
  console.log(`  Situação:  ${site?.status ?? "—"}${site?.note ? ` · ${site.note}` : ""}`);
  console.log(`  Nota:      ${site?.health ?? "—"}`);
  console.log(`  Instagram: ${signals.instagram ?? "— não encontrado"}`);
  console.log(`  WhatsApp:  ${signals.whatsapp ?? "— não encontrado"}`);
  console.log(`  E-mail:    ${signals.email ?? "— não encontrado"}`);
  for (const issue of site?.issues ?? []) console.log(`  ! ${issue.label}`);
}
