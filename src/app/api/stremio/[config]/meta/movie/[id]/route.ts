import { allowed, catalogBit, decodeConfig as verify } from "@/lib/access";
import { NextRequest, NextResponse } from "next/server";
import { decodeConfig, baseUrl } from "@/lib/manifest";
import { login, getTorrentTitle } from "@/lib/rutracker";
import { isBtdigId, parseBtdigId } from "@/lib/btdigid";
import { isNyaaId, parseNyaaId } from "@/lib/nyaaid";
import { isExtId, parseExtId } from "@/lib/exttoid";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Content-Type": "application/json",
};
export const OPTIONS = () =>
  new NextResponse(null, { status: 204, headers: CORS });

// Meta detalhada para itens do catálogo WWE (ids "wwe-rt-<torrentId>").
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ config: string; id: string }> },
) {
  const { config, id: rawId } = await params;
  if (!allowed(config, rawId))
    return NextResponse.json({ meta: null }, { headers: CORS });
  const id = rawId.replace(/\.json$/, "");
  // A rota vive em /meta/<movie|series>/[id] — o tipo vem do segmento do URL.
  const type = "movie";
  const base = baseUrl(req);
  const releaseInfo = (t: string) =>
    t.match(/\d{2}\.\d{2}\.\d{4}|\d{4}\.\d{2}\.\d{2}/)?.[0] ?? "";

  // ── Item do catálogo Nyaa: "ny-<infoHash>-<viewId>-<b64url(título)>" ──
  // Público (DHT): resolvido antes de qualquer decodeConfig/login.
  if (isNyaaId(id)) {
    const n = parseNyaaId(id);
    if (!n) return NextResponse.json({ meta: null }, { headers: CORS });
    const title = n.title || `Nyaa ${n.hash.slice(0, 8)}`;
    return NextResponse.json(
      {
        meta: {
          id,
          type,
          name: title,
          poster: `${base}/logo.svg`,
          description: `${title}\n[Nyaa]`,
          releaseInfo: releaseInfo(title),
        },
      },
      { headers: CORS },
    );
  }

  // ── Item do BTDig (catálogo "btdig"): "bt-<infoHash>-<b64url(título)>" ──
  // Os torrents do BTDig são PÚBLICOS (DHT): o metadata é derivado do próprio
  // id e NÃO deve depender de credenciais nem de login do RuTracker. Por isso
  // este ramo é resolvido ANTES de qualquer decodeConfig/login — caso
  // contrário um pedido de meta falharia (ou demoraria) por causa do
  // RuTracker, mesmo sendo o conteúdo público.
  if (isBtdigId(id)) {
    const btdig = parseBtdigId(id);
    if (!btdig) return NextResponse.json({ meta: null }, { headers: CORS });
    const title = btdig.title || `BTDig ${btdig.hash.slice(0, 8)}`;
    return NextResponse.json(
      {
        meta: {
          id,
          type,
          name: title,
          poster: `${base}/logo.svg`,
          description: `${title}\n[BTDig]`,
          releaseInfo: releaseInfo(title),
        },
      },
      { headers: CORS },
    );
  }

  if (isExtId(id)) {
    const ex = parseExtId(id);
    if (!ex) return NextResponse.json({ meta: null }, { headers: CORS });
    const title =
      ex.title ||
      `EXT.to ${ex.hash ? ex.hash.slice(0, 8) : `#${ex.extId ?? ""}`}`;
    return NextResponse.json(
      {
        meta: {
          id,
          type,
          name: title,
          poster: `${base}/logo.svg`,
          description: `${title}\n[EXT.to]`,
          releaseInfo: releaseInfo(title),
        },
      },
      { headers: CORS },
    );
  }

  const cfg = decodeConfig(config);
  if (!cfg) return NextResponse.json({ meta: null }, { headers: CORS });

  try {
    await login(cfg.username, cfg.password);

    // Item do catálogo "rutracker-search": "rt-<topicId>"
    if (id.startsWith("rt-")) {
      const torrentId = id.slice("rt-".length);
      if (!/^\d+$/.test(torrentId))
        return NextResponse.json({ meta: null }, { headers: CORS });
      let info: { title: string; description: string } | null = null;
      try {
        info = await getTorrentTitle(torrentId);
      } catch {
        info = null;
      }
      const title = info?.title ?? `RuTracker torrent #${torrentId}`;
      return NextResponse.json(
        {
          meta: {
            id,
            type,
            name: title,
            poster: `${base}/logo.svg`,
            description: info?.description ?? title,
            releaseInfo: releaseInfo(title),
          },
        },
        { headers: CORS },
      );
    }

    // Item do RuTracker: "wwe-rt-<torrentId>"
    if (!id.startsWith("wwe-rt-")) {
      return NextResponse.json({ meta: null }, { headers: CORS });
    }
    const torrentId = id.slice("wwe-rt-".length);
    let info: { title: string; description: string } | null = null;
    try {
      info = await getTorrentTitle(torrentId);
    } catch {
      info = null;
    }
    const title = info?.title ?? `WWE torrent #${torrentId}`;
    return NextResponse.json(
      {
        meta: {
          id,
          type,
          name: title,
          poster: `${base}/logo.svg`,
          description: info?.description ?? title,
          releaseInfo: releaseInfo(title),
        },
      },
      { headers: CORS },
    );
  } catch {
    return NextResponse.json({ meta: null }, { headers: CORS });
  }
}
