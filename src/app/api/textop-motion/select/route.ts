export const runtime = "nodejs";

import { NextResponse } from "next/server";

import { selectTextOpArtifactMotion } from "@/server/textopMotionCatalog";

type SelectMotionBody = {
  message?: unknown;
  intent?: unknown;
};

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as SelectMotionBody;
    const message = typeof body.message === "string" ? body.message : "";
    const selection = selectTextOpArtifactMotion(message, body.intent);

    return NextResponse.json({
      ok: true,
      ...selection,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
