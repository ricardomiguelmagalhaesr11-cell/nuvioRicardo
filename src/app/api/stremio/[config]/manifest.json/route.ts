import { allowed, catalogBit, decodeConfig as verify } from "@/lib/access";
import { NextRequest, NextResponse } from "next/server";
import { manifest, baseUrl } from "@/lib/manifest";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Content-Type": "application/json",
};
export const OPTIONS = () =>
  new NextResponse(null, { status: 204, headers: CORS });

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ config: string }> },
) {
  const { config } = await params;
  const cfg = verify(config);
  if (!cfg)
    return NextResponse.json(
      { error: "URL inválido" },
      { status: 403, headers: CORS },
    );
  const m = manifest(baseUrl(req));
  m.catalogs = m.catalogs.filter((c) => catalogBit(c.id) & cfg.mask);
  m.behaviorHints = { configurable: true }; // configured → not required
  return NextResponse.json(m, { headers: CORS });
}
