// Testa a extração de Instagram, WhatsApp e e-mail com padrões reais de sites (sem internet).
// Uso: node --experimental-strip-types scripts/test-contact-signals.mts
import { extractContactSignals } from "../src/lib/website-signals.ts";

type Case = { name: string; kind: "instagram" | "whatsapp" | "email"; html: string; expect?: string };
const cases: Case[] = [
  { kind: "whatsapp", name: "Site real (Aviz, Elementor): wa.me com ?text=", html: `<a class="elementor-button" href="https://wa.me/5547999192061?text=%20Oi%2C%20estou%20navegando%20no%20seu%20site">Falar com a Aviz</a>`, expect: "+5547999192061" },
  { kind: "instagram", name: "Site real (Aviz, Elementor): perfil com barra final", html: `<a href="https://www.instagram.com/avizcontabilidade/" target="_blank"><i class="fab fa-instagram"></i></a><a href="https://www.facebook.com/avizcontabilidade">`, expect: "@avizcontabilidade" },
  { kind: "whatsapp", name: "Link wa.me simples", html: `<a href="https://wa.me/351912345678">`, expect: "+351912345678" },
  { kind: "whatsapp", name: "wa.me com +", html: `<a href="https://wa.me/+351912345678">`, expect: "+351912345678" },
  { kind: "whatsapp", name: "api.whatsapp.com/send?phone=", html: `<a href="https://api.whatsapp.com/send?phone=351912345678&text=Ola">`, expect: "+351912345678" },
  { kind: "whatsapp", name: "phone depois de text (&amp;)", html: `<a href="https://api.whatsapp.com/send?text=Ola&amp;phone=351912345678">`, expect: "+351912345678" },
  { kind: "whatsapp", name: "web.whatsapp.com", html: `<a href="https://web.whatsapp.com/send?phone=351912345678">`, expect: "+351912345678" },
  { kind: "whatsapp", name: "whatsapp://send com espaços", html: `<a href="whatsapp://send?phone=+351 912 345 678">`, expect: "+351912345678" },
  { kind: "whatsapp", name: "Plugin Joinchat (JSON)", html: `<div class="joinchat" data-settings='{"telephone":"351912345678","mobile_only":false}'></div>`, expect: "+351912345678" },
  { kind: "whatsapp", name: "Plugin Click to Chat", html: `<script>var ht_ctc_chat_var = {"number":"351912345678","pre_filled":""};</script>`, expect: "+351912345678" },
  { kind: "whatsapp", name: "JSON escapado (Wix/Linktree)", html: `{"url":"https:\\/\\/wa.me\\/351912345678"}`, expect: "+351912345678" },
  { kind: "whatsapp", name: "Link curto wa.link", html: `<a href="https://wa.link/abc123">`, expect: "https://wa.link/abc123" },
  { kind: "whatsapp", name: "Só grupo (não é contacto)", html: `<a href="https://chat.whatsapp.com/AbCdEf123">`, expect: undefined },
  { kind: "instagram", name: "Perfil normal", html: `<a href="https://www.instagram.com/limpezas.porto/">`, expect: "@limpezas.porto" },
  { kind: "instagram", name: "Post antes do perfil", html: `<a href="https://www.instagram.com/p/Cxyz123/">post</a><a href="https://instagram.com/limpezasporto">perfil</a><a href="https://instagram.com/limpezasporto">`, expect: "@limpezasporto" },
  { kind: "instagram", name: "Sem https (//instagram.com)", html: `<a href="//instagram.com/limpezas_porto">`, expect: "@limpezas_porto" },
  { kind: "instagram", name: "JSON escapado", html: `{"link":"https:\\/\\/www.instagram.com\\/limpezas_porto"}`, expect: "@limpezas_porto" },
  { kind: "instagram", name: "instagr.am", html: `<a href="https://instagr.am/limpezas">`, expect: "@limpezas" },
  { kind: "instagram", name: "Só script de embed", html: `<script src="https://www.instagram.com/embed.js"></script>`, expect: undefined },
  { kind: "email", name: "mailto normal", html: `<a href="mailto:geral@empresa.pt">`, expect: "geral@empresa.pt" },
  { kind: "email", name: "MAILTO maiúsculo", html: `<a href="MAILTO:Geral@Empresa.pt">`, expect: "geral@empresa.pt" },
  { kind: "email", name: "mailto codificado (%40)", html: `<a href="mailto:info%40empresa.pt">`, expect: "info@empresa.pt" },
  { kind: "email", name: "E-mail só em texto", html: `<footer>Contacte-nos: geral@limpezasporto.pt</footer>`, expect: "geral@limpezasporto.pt" },
  { kind: "email", name: "Protegido pela Cloudflare", html: `<a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="42252730232e02272f32302731236c3236">[email&#160;protected]</a>`, expect: "geral@empresa.pt" },
  { kind: "email", name: "Lixo (logo@2x.png, sentry)", html: `<img src="logo@2x.png"><script>dsn:"abc@sentry.wixpress.com"</script>`, expect: undefined },
];

let ok = 0;
for (const c of cases) {
  const got = extractContactSignals(c.html)[c.kind];
  const pass = (got ?? "").toLowerCase() === (c.expect ?? "").toLowerCase();
  ok += Number(pass);
  console.log(`${pass ? "✓" : "✗"} ${c.kind.padEnd(9)} | ${c.name}${pass ? "" : `  -> obtido ${got}, esperado ${c.expect}`}`);
}
console.log(`\n${ok}/${cases.length} corretos`);
process.exitCode = ok === cases.length ? 0 : 1;
