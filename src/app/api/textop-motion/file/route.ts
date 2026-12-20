export const runtime = "nodejs";

import { readFile } from "fs/promises";
import { NextResponse } from "next/server";

import { resolveTextOpArtifactMotionFile } from "@/server/textopMotionCatalog";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const file = resolveTextOpArtifactMotionFile(id);

  if (!file) {
    return NextResponse.json(
      { ok: false, error: "TextOp motion file not found" },
      { status: 404 },
    );
  }

  const bytes = await readFile(file);
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);

  return new Response(body, {
    headers: {
      "content-type": "application/octet-stream",
      "cache-control": "public, max-age=3600",
    },
  });
}
