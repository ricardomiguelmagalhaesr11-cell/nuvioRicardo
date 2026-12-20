import { allowed, catalogBit, decodeConfig as verify } from "@/lib/access";
import { NextRequest, NextResponse } from "next/server";
import { decodeConfig, baseUrl } from "@/lib/manifest";
import {
  login,
  getTorrentTitle,
  getTorrentFileList,
  getTorrentFileListByInfoHash,
} from "@/lib/rutracker";
import { isBtdigId, parseBtdigId } from "@/lib/btdigid";
import { isNyaaId, parseNyaaId } from "@/lib/nyaaid";
import { isExtId, parseExtId } from "@/lib/exttoid";
import { getNyaaFileList } from "@/lib/nyaa";
import { getTorrentFileList as getExtTorrentFileList } from "@/lib/extto";
import { buildVideosFromFiles } from "@/lib/metavideos";
import { withTimeout } from "@/lib/timeout";

/** Lista de episódios (videos) de um tópico do RuTracker, para a meta de série. */
async function buildVideos(torrentId: string, itemId: string, title: string) {
  try {
    const files = await withTimeout(getTorrentFileList(torrentId), 12_000);
    if (!files) return [];
    return buildVideosFromFiles(itemId, files, title);
  } catch {
    return [];
  }
}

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
  // A rota vive em /meta/<movie|series>/[id] — derivar o tipo do URL para que
  // o meta devolvido tenha sempre o tipo correcto.
  const type = "series";
  const base = baseUrl(req);
  const releaseInfo = (t: string) =>
    t.match(/\d{2}\.\d{2}\.\d{4}|\d{4}\.\d{2}\.\d{2}/)?.[0] ?? "";

  // ── Item do catálogo Nyaa: "ny-<infoHash>-<viewId>-<b64url(título)>" ──
  // Público (DHT): resolvido antes de qualquer decodeConfig/login.
  if (isNyaaId(id)) {
    const n = parseNyaaId(id);
    if (!n) return NextResponse.json({ meta: null }, { headers: CORS });
    const title = n.title || `Nyaa ${n.hash.slice(0, 8)}`;
    let videos: ReturnType<typeof buildVideosFromFiles> = [];
    try {
      videos = buildVideosFromFiles(
        id,
        await getNyaaFileList(n.hash, n.viewId),
        title,
      );
    } catch {
      videos = [];
    }
    return NextResponse.json(
      {
        meta: {
          id,
          type,
          name: title,
          poster: `${base}/logo.svg`,
          description: `${title}\n[Nyaa]`,
          releaseInfo: releaseInfo(title),
          ...(videos.length ? { videos } : {}),
        },
      },
      { headers: CORS },
    );
  }

  // ── Item do BTDig (catálogo "btdig"): "bt-<infoHash>-<b64url(título)>" ──
  // Os torrents do BTDig são PÚBLICOS (DHT): o metadata é derivado do próprio
  // id e NÃO deve depender de credenciais nem de login do RuTracker. Por isso
  // este ramo é resolvido ANTES de qualquer decodeConfig/login.
  if (isBtdigId(id)) {
    const btdig = parseBtdigId(id);
    if (!btdig) return NextResponse.json({ meta: null }, { headers: CORS });
    const title = btdig.title || `BTDig ${btdig.hash.slice(0, 8)}`;
    // Séries: listar os episódios a partir dos metadados do torrent (públicos).
    let videos: ReturnType<typeof buildVideosFromFiles> = [];
    try {
      const { getTorrentFileListByInfoHash } = await import("@/lib/rutracker");
      videos = buildVideosFromFiles(
        id,
        await getTorrentFileListByInfoHash(btdig.hash),
        title,
      );
    } catch {
      videos = [];
    }
    return NextResponse.json(
      {
        meta: {
          id,
          type,
          name: title,
          poster: `${base}/logo.svg`,
          description: `${title}\n[BTDig]`,
          releaseInfo: releaseInfo(title),
          ...(videos.length ? { videos } : {}),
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
    let videos: ReturnType<typeof buildVideosFromFiles> = [];
    try {
      let files = ex.hash
        ? await withTimeout(getTorrentFileListByInfoHash(ex.hash), 6_000)
        : null;
      if (!files && ex.extId) {
        files = await withTimeout(getExtTorrentFileList(ex.extId), 10_000);
      }
      videos = buildVideosFromFiles(id, files, title);
    } catch {
      videos = [];
    }
    return NextResponse.json(
      {
        meta: {
          id,
          type,
          name: title,
          poster: `${base}/logo.svg`,
          description: `${title}\n[EXT.to]`,
          releaseInfo: releaseInfo(title),
          ...(videos.length ? { videos } : {}),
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
      // Para séries o Stremio precisa da lista de VÍDEOS (episódios) — sem
      // isto o item aparece mas não tem episódios para abrir.
      const videos = await buildVideos(torrentId, id, title);
      return NextResponse.json(
        {
          meta: {
            id,
            type,
            name: title,
            poster: `${base}/logo.svg`,
            description: info?.description ?? title,
            releaseInfo: releaseInfo(title),
            ...(videos.length ? { videos } : {}),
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
