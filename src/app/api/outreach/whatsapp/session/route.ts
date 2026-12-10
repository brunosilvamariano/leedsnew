import { NextResponse } from "next/server";
import { currentUser, validOrigin } from "@/lib/access";
import { canWrite } from "@/lib/billing";
import {
  canUseWhatsappSender,
  whatsappConfig,
  whatsappSession,
} from "@/lib/whatsapp-server";

async function handle(method: "GET" | "POST" | "DELETE", request?: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const user = await currentUser();
  if (!user)
    return NextResponse.json(
      { error: "Entre para continuar." },
      { status: 401, headers },
    );
  if (method !== "GET" && request && !validOrigin(request))
    return NextResponse.json(
      { error: "Origem inválida." },
      { status: 403, headers },
    );
  if (!canUseWhatsappSender(user))
    return NextResponse.json(
      {
        configured: false,
        status: "disconnected",
        error: "A conexão do WhatsApp está restrita aos usuários autorizados.",
      },
      { status: 403, headers },
    );
  if (method !== "GET" && !(await canWrite(user)))
    return NextResponse.json(
      { error: "Ative sua assinatura em Meu plano." },
      { status: 402, headers },
    );
  const config = whatsappConfig();
  if (!config)
    return NextResponse.json(
      { configured: false, status: "disconnected" },
      { headers },
    );
  return NextResponse.json(
    {
      configured: true,
      mode: config.cloud ? "cloud" : "local",
      ...(await whatsappSession(config, method)),
    },
    { headers },
  );
}

export async function GET() {
  return handle("GET");
}
export async function POST(request: Request) {
  return handle("POST", request);
}
export async function DELETE(request: Request) {
  return handle("DELETE", request);
}
