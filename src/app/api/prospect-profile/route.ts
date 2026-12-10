import { NextResponse } from "next/server";
import { currentUser, validOrigin } from "@/lib/access";
import { canWrite } from "@/lib/billing";
import { prisma } from "@/lib/prisma";
import { prospectProfileSchema } from "@/lib/prospect-profile-schema";

export async function PUT(request: Request) {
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
      { error: "Ative sua assinatura para salvar." },
      { status: 402 },
    );
  try {
    const raw = await request.text();
    if (raw.length > 15000)
      return NextResponse.json(
        { error: "Perfil muito grande." },
        { status: 413 },
      );
    const data = prospectProfileSchema.parse(JSON.parse(raw));
    const record = await prisma.workspaceRecord.upsert({
      where: { id: `prospect-profile:${user.id}` },
      create: {
        id: `prospect-profile:${user.id}`,
        userId: user.id,
        kind: "prospect-profile",
        data,
      },
      update: { data },
    });
    return NextResponse.json(record);
  } catch {
    return NextResponse.json(
      { error: "Confira a oferta e os filtros do perfil." },
      { status: 400 },
    );
  }
}
