import { is1080, bySeeds, isWweQuality } from "@/lib/quality";
import { cached } from "@/lib/imdb";
import { allowed, catalogBit, decodeConfig as verify } from "@/lib/access";
import { NextRequest, NextResponse } from "next/server";
import { decodeConfig } from "@/lib/manifest";
import {
  login,
  search,
  getMagnet,
  extractInfoHash,
  getEpisodeFile,
  getEpisodeFileByInfoHash,
  getTorrentFileList,
  getTorrentFileListByInfoHash,
  getTorrentMeta,
} from "@/lib/rutracker";
import { withTimeout } from "@/lib/timeout";
import {
  searchWithMagnets as extSearchWithMagnets,
  getEpisodeFile as extGetEpisodeFile,
  getTorrentFileList as extGetTorrentFileList,
  getMagnetById as extGetMagnetById,
} from "@/lib/extto";
import { listVideoFiles, selectEpisode } from "@/lib/torrentfiles";
import { searchBtdig, btdigViaBrowser } from "@/lib/btdig";
import {
  searchNyaa,
  getNyaaFileList,
  getNyaaEpisodeFile,
  rankNyaaTitle,
  NYAA_TRACKERS,
} from "@/lib/nyaa";
import { isNyaaId, parseNyaaId } from "@/lib/nyaaid";
import { isBtdigId, parseBtdigId } from "@/lib/btdigid";
import { isExtId, parseExtId } from "@/lib/exttoid";
import { parseStreamId } from "@/lib/streamid";
import customMagnetsJson from "@/lib/custom-magnets.json";
import {
  getIMDBInfo,
  buildSearchQueries,
  rankTitle,
  isWrestling,
  getEpisodeDate,
  wrestlingWords,
  rankWrestling,
  rankWrestlingByNumber,
} from "@/lib/imdb";
import { forumsFor, QUALITY_ORDER, type ForumQuality } from "@/lib/groups";
import { isRelevantTitle, relevanceScore, normalizeTitle } from "@/lib/titles";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Content-Type": "application/json",
};

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
export const OPTIONS = () =>
  new NextResponse(null, { status: 204, headers: CORS });

// RuTracker forum IDs para cinema/séries estrangeiros
// NOTA: a lista de fóruns NÃO é fixa — vem de `src/lib/groups.ts`
// (groups.json), que contém os fóruns-FOLHA curados com a qualidade
// deduzida do nome. Só os fóruns-folha devolvem descendentes completos
// quando se usa o filtro `f[]`.
const WRESTLING_FORUM_IDS = ["343", "845"]; // 343: Professional Wrestling, 845: Рестлинг

// Trackers públicos por omissão — o endpoint AJAX do EXT.to devolve magnets
// sem &tr=, e sem trackers o Nuvio não consegue achar peers (só por DHT).
const DEFAULT_TRACKERS = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.tracker.cl:1337/announce",
  "udp://tracker.openbittorrent.com:6969/announce",
  "udp://exodus.desync.com:6969/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://open.demonii.com:1337/announce",
  "udp://tracker.publictracker.xyz:6969/announce",
];

/** Tamanho em bytes → "3.35 GB" (formato usado nos títulos dos streams). */
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(2)} ${units[i]}`;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ config: string; type: string; id: string }> },
) {
  const { config, type, id: rawId } = await params;
  if (!allowed(config, rawId))
    return NextResponse.json({ streams: [] }, { headers: CORS });
  if (rawId.length > 4096 || !["movie", "series"].includes(type))
    return NextResponse.json({ streams: [] }, { headers: CORS });
  if (!rawId.startsWith("tt")) return resolveStreams(config, type, rawId);
  const key = `${config}:${type}:${rawId}`;
  const streams = await cached(
    key,
    async () => {
      const response = await resolveStreams(config, type, rawId);
      return (await response.json()).streams || [];
    },
    120000,
  );
  return NextResponse.json({ streams }, { headers: CORS });
}
async function resolveStreams(config: string, type: string, rawId: string) {
  const { id, season, episode } = parseStreamId(rawId);

  // ─── Item do catálogo Nyaa (id "ny-<hash>-<viewId>-<b64(título)>") ───────
  // Público (DHT): não precisa de credenciais nem de sessão do RuTracker.
  if (isNyaaId(id)) {
    const n = parseNyaaId(id);
    if (!n) return NextResponse.json({ streams: [] }, { headers: CORS });
    const sources = NYAA_TRACKERS.map((tr) => `tracker:${tr}`);
    const files = await getNyaaFileList(n.hash, n.viewId);
    const videos = files ? listVideoFiles(files) : [];
    const baseTitle = n.title || `Nyaa #${n.viewId}`;

    if (episode !== undefined && files) {
      const hit = selectEpisode(files!, season, episode);
      if (hit) {
        if (!is1080(baseTitle, hit.name)) return NextResponse.json({ streams: [] }, { headers: CORS });
        return NextResponse.json(
          {
            streams: [
              {
                name: `Nyaa\n${formatBytes(hit.size)}`,
                title: `${hit.name}\n${formatBytes(hit.size)}\n\u{1F464} Nyaa`,
                infoHash: n.hash,
                sources,
                fileIdx: hit.fileIdx,
              },
            ],
          },
          { headers: CORS },
        );
      }
    }

    if (videos.length > 1) {
      return NextResponse.json(
        {
          streams: videos.filter(v => is1080(baseTitle, v.name)).map((v) => ({
            name: `Nyaa\n${formatBytes(v.size)}`,
            title: `${v.name}\n${formatBytes(v.size)}\n\u{1F464} Nyaa`,
            infoHash: n.hash,
            sources,
            fileIdx: v.fileIdx,
          })),
        },
        { headers: CORS },
      );
    }

    if (!is1080(baseTitle, videos[0]?.name)) return NextResponse.json({ streams: [] }, { headers: CORS });
    const only = videos.length === 1 ? videos[0] : null;
    return NextResponse.json(
      {
        streams: [
          {
            name: `Nyaa\n${only ? formatBytes(only.size) : "Torrent"}`,
            title: `${baseTitle}\n\u{1F464} Nyaa`,
            infoHash: n.hash,
            sources,
            ...(only ? { fileIdx: only.fileIdx } : {}),
          },
        ],
      },
      { headers: CORS },
    );
  }

  // ─── Item do catálogo BTDig (id "bt-<hash>-<b64(título)>") ───────────────
  // Público (DHT): não precisa de credenciais nem de sessão do RuTracker.
  if (isBtdigId(id)) {
    const b = parseBtdigId(id);
    if (!b) return NextResponse.json({ streams: [] }, { headers: CORS });
    const sources = DEFAULT_TRACKERS.map((tr) => `tracker:${tr}`);
    const files = await getTorrentFileListByInfoHash(b.hash);
    const videos = files ? listVideoFiles(files) : [];
    const baseTitle = b.title || `BTDig ${b.hash.slice(0, 8)}`;

    if (episode !== undefined && files) {
      const hit = selectEpisode(files!, season, episode);
      if (hit) {
        if (!is1080(baseTitle, hit.name)) return NextResponse.json({ streams: [] }, { headers: CORS });
        return NextResponse.json(
          {
            streams: [
              {
                name: `BTDig\n${formatBytes(hit.size)}`,
                title: `${hit.name}\n${formatBytes(hit.size)}\n\u{1F464} BTDig`,
                infoHash: b.hash,
                sources,
                fileIdx: hit.fileIdx,
              },
            ],
          },
          { headers: CORS },
        );
      }
    }

    if (videos.length > 1) {
      return NextResponse.json(
        {
          streams: videos.filter(v => is1080(baseTitle, v.name)).map((v) => ({
            name: `BTDig\n${formatBytes(v.size)}`,
            title: `${v.name}\n${formatBytes(v.size)}\n\u{1F464} BTDig`,
            infoHash: b.hash,
            sources,
            fileIdx: v.fileIdx,
          })),
        },
        { headers: CORS },
      );
    }

    if (!is1080(baseTitle, videos[0]?.name)) return NextResponse.json({ streams: [] }, { headers: CORS });
    const only = videos.length === 1 ? videos[0] : null;
    return NextResponse.json(
      {
        streams: [
          {
            name: `BTDig\n${only ? formatBytes(only.size) : "Torrent"}`,
            title: `${baseTitle}\n\u{1F464} BTDig`,
            infoHash: b.hash,
            sources,
            ...(only ? { fileIdx: only.fileIdx } : {}),
          },
        ],
      },
      { headers: CORS },
    );
  }

  if (isExtId(id)) {
    const ex = parseExtId(id);
    if (!ex) return NextResponse.json({ streams: [] }, { headers: CORS });
    let hash = ex.hash ?? null;
    let magnet: string | null = null;
    if (!hash && ex.extId) {
      magnet = await withTimeout(extGetMagnetById(ex.extId), 15_000);
      if (magnet) hash = extractInfoHash(magnet);
    }
    if (!hash && !magnet)
      return NextResponse.json({ streams: [] }, { headers: CORS });

    const magnetTrackers = magnet
      ? [...magnet.matchAll(/&tr=([^&]+)/g)]
          .map((m) => safeDecode(m[1]))
          .filter(Boolean)
      : [];
    const trackers = magnetTrackers.length ? magnetTrackers : DEFAULT_TRACKERS;
    const sources = trackers.map((tr) => `tracker:${tr}`);
    const streamSource = hash ? { infoHash: hash, sources } : { url: magnet! };

    let files = ex.extId
      ? await withTimeout(extGetTorrentFileList(ex.extId), 6_000)
      : null;
    if (!files && hash) {
      files = await withTimeout(getTorrentFileListByInfoHash(hash), 6_000);
    }
    const videos = files ? listVideoFiles(files) : [];
    const baseTitle =
      ex.title || `EXT.to ${hash ? hash.slice(0, 8) : `#${ex.extId ?? ""}`}`;

    if (episode !== undefined && files) {
      const hit = selectEpisode(files, season, episode);
      if (hit) {
        if (!is1080(baseTitle, hit.name)) return NextResponse.json({ streams: [] }, { headers: CORS });
        return NextResponse.json(
          {
            streams: [
              {
                name: `EXT.to\n${formatBytes(hit.size)}`,
                title: `${hit.name}\n${formatBytes(hit.size)}\n\u{1F464} EXT.to`,
                ...streamSource,
                fileIdx: hit.fileIdx,
              },
            ],
          },
          { headers: CORS },
        );
      }
    }

    if (videos.length > 1) {
      return NextResponse.json(
        {
          streams: videos.filter(v => is1080(baseTitle, v.name)).map((v) => ({
            name: `EXT.to\n${formatBytes(v.size)}`,
            title: `${v.name}\n${formatBytes(v.size)}\n\u{1F464} EXT.to`,
            ...streamSource,
            fileIdx: v.fileIdx,
          })),
        },
        { headers: CORS },
      );
    }

    if (!is1080(baseTitle, videos[0]?.name)) return NextResponse.json({ streams: [] }, { headers: CORS });
    const only = videos.length === 1 ? videos[0] : null;
    return NextResponse.json(
      {
        streams: [
          {
            name: `EXT.to\n${only ? formatBytes(only.size) : "Torrent"}`,
            title: `${baseTitle}\n\u{1F464} EXT.to`,
            ...streamSource,
            ...(only ? { fileIdx: only.fileIdx } : {}),
          },
        ],
      },
      { headers: CORS },
    );
  }

  const cfg = decodeConfig(config);
  if (!cfg) return NextResponse.json({ streams: [] }, { headers: CORS });

  try {
    if (!id.startsWith("tt") && !(await login(cfg.username, cfg.password)))
      return NextResponse.json({ streams: [] }, { headers: CORS });

    // ─── Item do catálogo "rutracker-search" (id "rt-<topicId>") ────────────
    // Reproduz directamente o torrent escolhido na pesquisa do catálogo.
    if (id.startsWith("rt-")) {
      const topicId = id.slice("rt-".length);
      if (!/^\d+$/.test(topicId))
        return NextResponse.json({ streams: [] }, { headers: CORS });
      const magnet = await getMagnet(topicId);
      if (!magnet) return NextResponse.json({ streams: [] }, { headers: CORS });
      const hash = extractInfoHash(magnet);
      const trackers = [
        ...[...magnet.matchAll(/&tr=([^&]+)/g)]
          .map((m) => safeDecode(m[1]))
          .filter(Boolean),
        ...(magnet.includes("&tr=") ? [] : DEFAULT_TRACKERS),
      ];
      const dn =
        safeDecode(magnet.match(/[?&]dn=([^&]+)/)?.[1] ?? "")
          .replace(/\.(mkv|mp4|avi|ts)$/i, "")
          .replace(/\./g, " ") || `RuTracker #${topicId}`;
      const fileList = await getTorrentFileList(topicId);
      const baseTitle = dn;
      const videos = fileList ? listVideoFiles(fileList) : [];

      // ── Série: o Stremio pede ":temporada:episódio" → escolher o ficheiro
      // desse episódio dentro do pack e devolver UM stream com o fileIdx.
      if (episode !== undefined && fileList) {
        const hit = selectEpisode(fileList, season, episode);
        if (hit) {
        if (!is1080(baseTitle, hit.name)) return NextResponse.json({ streams: [] }, { headers: CORS });
          const streams = [
            {
              name: `RuTracker\n${formatBytes(hit.size)}`,
              title: `${hit.name}\n${formatBytes(hit.size)}\n\u{1F464} via pesquisa`,
              ...(hash
                ? {
                    infoHash: hash,
                    sources: trackers.map((tr) => `tracker:${tr}`),
                  }
                : { url: magnet }),
              fileIdx: hit.fileIdx,
            },
          ];
          return NextResponse.json({ streams }, { headers: CORS });
        }
      }

      // PACK com vários vídeos → um stream por ficheiro (com fileIdx), para o
      // cliente saber qual reproduzir (igual ao item "bt-" do BTDig).
      if (videos.length > 1) {
        const streams = videos.filter(v => is1080(baseTitle, v.name)).map((v) => ({
          name: `RuTracker\n${formatBytes(v.size)}`,
          title: `${v.name}\n${formatBytes(v.size)}\n\u{1F464} via pesquisa`,
          ...(hash
            ? { infoHash: hash, sources: trackers.map((tr) => `tracker:${tr}`) }
            : { url: magnet }),
          fileIdx: v.fileIdx,
        }));
        return NextResponse.json({ streams }, { headers: CORS });
      }
      if (!is1080(baseTitle, videos[0]?.name)) return NextResponse.json({ streams: [] }, { headers: CORS });
      const streams = [
        {
          name: `RuTracker\nPesquisa`,
          title: `${dn}\n\u{1F464} via pesquisa`,
          ...(hash
            ? { infoHash: hash, sources: trackers.map((tr) => `tracker:${tr}`) }
            : { url: magnet }),
          ...(videos.length === 1 ? { fileIdx: videos[0].fileIdx } : {}),
        },
      ];
      return NextResponse.json({ streams }, { headers: CORS });
    }

    // ─── Item do catálogo WWE (id "wwe-rt-<torrentId>") ─────────────────────
    // Reproduz diretamente o torrent escolhido no catálogo WWE.
    if (id.startsWith("wwe-rt-")) {
      const torrentId = id.slice("wwe-rt-".length);
      if (!/^\d+$/.test(torrentId))
        return NextResponse.json({ streams: [] }, { headers: CORS });
      const magnet = await getMagnet(torrentId);
      if (!magnet) return NextResponse.json({ streams: [] }, { headers: CORS });
      const hash = extractInfoHash(magnet);
      const trackers = [
        ...[...magnet.matchAll(/&tr=([^&]+)/g)]
          .map((m) => safeDecode(m[1]))
          .filter(Boolean),
        ...(magnet.includes("&tr=") ? [] : DEFAULT_TRACKERS),
      ];
      const dn =
        safeDecode(magnet.match(/[?&]dn=([^&]+)/)?.[1] ?? "")
          .replace(/\.(mkv|mp4|avi|ts)$/i, "")
          .replace(/\./g, " ") || `WWE torrent #${torrentId}`;
      // PACK com vários vídeos → um stream por ficheiro (com fileIdx), para o
      // cliente saber qual reproduzir (igual ao item "bt-" do BTDig).
      const fileList = await getTorrentFileList(torrentId);
      const baseTitle = dn;
      const videos = fileList ? listVideoFiles(fileList) : [];

      // Série: escolher o ficheiro do episódio pedido dentro do pack.
      if (episode !== undefined && fileList) {
        const hit = selectEpisode(fileList, season, episode);
        if (hit) {
        if (!isWweQuality(baseTitle, hit.name)) return NextResponse.json({ streams: [] }, { headers: CORS });
          return NextResponse.json(
            {
              streams: [
                {
                  name: `RuTracker\n${formatBytes(hit.size)}`,
                  title: `${hit.name}\n${formatBytes(hit.size)}\n\u{1F464} via catálogo WWE`,
                  ...(hash
                    ? {
                        infoHash: hash,
                        sources: trackers.map((tr) => `tracker:${tr}`),
                      }
                    : { url: magnet }),
                  fileIdx: hit.fileIdx,
                },
              ],
            },
            { headers: CORS },
          );
        }
      }

      if (videos.length > 1) {
        const streams = videos.filter(v => isWweQuality(baseTitle, v.name)).map((v) => ({
          name: `RuTracker\n${formatBytes(v.size)}`,
          title: `${v.name}\n${formatBytes(v.size)}\n\u{1F464} via catálogo WWE`,
          ...(hash
            ? { infoHash: hash, sources: trackers.map((tr) => `tracker:${tr}`) }
            : { url: magnet }),
          fileIdx: v.fileIdx,
        }));
        return NextResponse.json({ streams }, { headers: CORS });
      }
      if (!isWweQuality(baseTitle, videos[0]?.name)) return NextResponse.json({ streams: [] }, { headers: CORS });
      const streams = [
        {
          name: `RuTracker\nWWE`,
          title: `${dn}\n\u{1F464} via catálogo WWE`,
          ...(hash
            ? { infoHash: hash, sources: trackers.map((tr) => `tracker:${tr}`) }
            : { url: magnet }),
          ...(videos.length === 1 ? { fileIdx: videos[0].fileIdx } : {}),
        },
      ];
      return NextResponse.json({ streams }, { headers: CORS });
    }

    // resolve IMDB → title (o sufixo ":temporada:episódio" já foi separado)
    const imdbId = id;
    if (!imdbId.startsWith("tt"))
      return NextResponse.json({ streams: [] }, { headers: CORS });

    const info = await getIMDBInfo(
      imdbId,
      type === "series" ? "series" : "movie",
    );
    if (!info) return NextResponse.json({ streams: [] }, { headers: CORS });

    // Wrestling (WWE/AEW): REGRA PRÓPRIA — pesquisa só pela MARCA ("wwe"),
    // nunca por temporadas/packs. Os episódios identificam-se pela DATA no
    // título ("WWE Raw 15.06.2026") e o rank escolhe o episódio pedido.
    const wrestling = isWrestling(info.title);
    const year = info.year?.split(/[–—-]/)[0]?.trim() || "";

    let airDate: string | undefined;
    let queries: string[];
    let forumIds: string[];
    const only1080 = true;
    let newestFirst = false;
    let rankOf: (title: string) => number;
    let wrestlingNumberFallback: ((title: string) => number) | null = null;

    if (wrestling) {
      forumIds = WRESTLING_FORUM_IDS;

      newestFirst = true; // "wwe" devolve milhares — recentes primeiro
      airDate =
        season !== undefined && episode !== undefined
          ? ((await getEpisodeDate(imdbId, season, episode)) ?? undefined)
          : undefined;
      queries = [
        info.title.match(/^(wwe|wwf|aew|tna|roh|njpw)\b/i)?.[1].toLowerCase() ??
          info.title,
      ];
      rankOf = (t) =>
        rankWrestling(t, {
          words: wrestlingWords(info.title),
          date: airDate,
          year: season === undefined ? year || undefined : undefined,
        });
      // Fallback: o Cinemeta nem sempre tem o episódio/data certos (ex.:
      // revival do Saturday Night's Main Event 2024-2026, numeração antiga).
      // Nesses casos identificar o evento pelo NÚMERO no título
      // ("Main Event 45", "WrestleMania XLV").
      if (episode !== undefined) {
        const words = wrestlingWords(info.title);
        wrestlingNumberFallback = (t) =>
          rankWrestlingByNumber(t, { words, episode });
      }
    } else {
      queries = buildSearchQueries(info, season, episode);
      const group = forumsFor(type === "series" ? "series" : "movie");
      forumIds = group.ids;
      rankOf = (t) =>
        season !== undefined ? rankTitle(t, season, episode) : 0;
    }

    // Títulos face aos quais os resultados têm de ser relevantes — o
    // título localizado, o título original e a base curta antes de ":".
    // Um torrent que não contenha estes tokens é de OUTRO título e é
    // descartado (o RuTracker devolve muitos falsos positivos).
    const relevantTitles = [
      info.title,
      info.originalTitle,
      info.title.split(/\s*[:—–-]\s*/)[0],
    ];

    type StreamItem = {
      size: string;
      episodeFile?: string;
      seeds: number;
      name: string;
      title: string;
      infoHash?: string;
      url?: string;
      sources?: string[];
      rank: number;
      torrentId?: string;
      source: string;
      extPath?: string;
      fileIdx?: number;
      verified?: boolean;
      quality?: ForumQuality;
      qualityOrder?: number;
      relevance?: number;
    };
    const found: StreamItem[] = [];
    const seen = new Set<string>();
    // Dedup por fonte: o mesmo torrent pode estar no RuTracker e no EXT.to com
    // nomes diferentes (ex.: cena "…NF.iNT.1080p.WEB.h265-HEEL" vs título PT/ru)
    // — mostrar ambos evita "desaparecer" o lançamento que o utilizador quer.
    const seenHashes = new Set<string>();

    const addStream = (
      t: {
        id: string;
        title: string;
        size: string;
        seeds: number;
        path?: string;
        fileIdx?: number;
        verified?: boolean;
        quality?: ForumQuality;
      },
      magnet: string,
      source: string,
      rank: number,
      relevance?: number,
    ) => {
      if (
        !is1080(t.title) ||
        !Number.isFinite(rank) ||
        (!wrestling && !isRelevantTitle(t.title, relevantTitles))
      )
        return;
      const hash = extractInfoHash(magnet);
      const key = hash ? `${source}:${hash}` : null;
      if (key && seenHashes.has(key)) return;
      if (key) seenHashes.add(key);
      // Stremio: torrent → infoHash + sources (trackers "tracker:...").
      // Sem `sources` o client só tem DHT para achar peers — no Nuvio isso
      // muitas vezes falha e o stream "não reproduz".
      const trackers = [
        ...[...magnet.matchAll(/&tr=([^&]+)/g)]
          .map((m) => safeDecode(m[1]))
          .filter(Boolean),
        ...(magnet.includes("&tr=") ? [] : DEFAULT_TRACKERS),
      ];
      found.push({
        size: t.size,
        seeds: t.seeds || 0,
        rank,
        torrentId: t.id,
        source,
        ...(t.path ? { extPath: t.path } : {}),
        ...(t.fileIdx !== undefined
          ? { fileIdx: t.fileIdx, verified: t.verified ?? true }
          : {}),
        ...(t.quality
          ? { quality: t.quality, qualityOrder: QUALITY_ORDER[t.quality] }
          : {}),
        ...(relevance !== undefined ? { relevance } : {}),
        name: `${source}\n1080p`,
        title: `${t.title}\n\u{1F464} ${t.seeds || 0} seeds | \u{1F4BE} ${t.size}`,
        ...(hash
          ? { infoHash: hash, sources: trackers.map((tr) => `tracker:${tr}`) }
          : { url: magnet }),
      });
    };

    let effectiveRank = rankOf;

    // O RuTracker (atrás da Cloudflare) pode levar 20 s por pesquisa e o Nuvio
    // desiste passados poucos segundos. As fontes correm em PARALELO e a
    // resposta leva o que estiver pronto dentro do prazo (STREAM_DEADLINE_MS).
    const DEADLINE_MS = Number(process.env.STREAM_DEADLINE_MS ?? 8500);

    const end = Date.now() + DEADLINE_MS;
    const rtTask = (async () => {
      if (!(cfg.mask & 1) || !(await login(cfg.username, cfg.password))) return;
      for (const q of queries) {
        if (Date.now() >= end) break;
        const results = await search(q, {
          forumIds,
          only1080,
          newestFirst,
          kind: type === "series" ? "series" : "movie",
          pages: 2,
          limit: 50,
        });
        console.log(
          `[rt] q="${q}" f=${forumIds.length} fóruns resultados=${results.length} ` +
            `comSeeds=${results.filter((r) => r.seeds > 0).length}`,
        );

        // Wrestling: se a data do Cinemeta não casou com nenhum torrent
        // (episódios ausentes do Cinemeta), tentar pelo número do evento.
        if (
          wrestlingNumberFallback &&
          !results.some((t) => t.seeds > 0 && Number.isFinite(rankOf(t.title)))
        ) {
          effectiveRank = wrestlingNumberFallback;
        }

        const cands: {
          t: (typeof results)[number];
          rank: number;
          relevance: number;
        }[] = [];
        for (const t of results) {
          if (seen.has(t.id) || t.seeds <= 0) continue;
          seen.add(t.id);

          // ── Relevância do título ─────────────────────────────────────────
          // O RuTracker devolve falsos positivos (ex.: "Breaking Bad Habits" ao
          // pedir "Breaking Bad"). Exigimos que o título contenha os tokens do
          // título pedido.
          if (!wrestling && !isRelevantTitle(t.title, relevantTitles)) {
            console.log(
              `[rt] descartado (título irrelevante): ${t.title.slice(0, 90)}`,
            );
            continue;
          }

          const rank = effectiveRank(t.title);
          if (!Number.isFinite(rank)) {
            console.log(`[rt] rejeitado rank=${rank}: ${t.title.slice(0, 90)}`);
            continue;
          }

          // Preferir áudio JAPONÊS: em empate de rank, lançamentos com "JAP"/
          // "JPN"/"Original" (áudio original japonês) vêm antes dos só-russo.
          const rankJap = /\bJAP\b|\bJPN\b|ЯПОН|ОРИДЖИН|ОРИГИНАЛ/i.test(
            t.title.toUpperCase(),
          )
            ? rank - 0.01
            : rank;

          cands.push({
            t,
            rank: rankJap,
            relevance: relevanceScore(t.title, relevantTitles),
          });
          if (cands.length >= 8) break;
        }

        // Magnet a partir do .torrent (HTTP autenticado): NÃO se abre
        // viewtopic.php no browser (20 s cada) — era isto que estourava o
        // tempo do Nuvio. O mesmo ficheiro dá também a lista de ficheiros
        // para escolher o episódio (fileIdx).
        cands.sort((a, b) => bySeeds(a.t, b.t) || a.rank - b.rank);
        await Promise.all(
          cands.map(async ({ t, rank, relevance }) => {
            let magnet: string | undefined = t.magnetLink;
            let fileIdx: number | undefined;
            if (!magnet) {
              const meta = await getTorrentMeta(t.id);
              if (!meta) return;
              magnet = `magnet:?xt=urn:btih:${meta.hash}&dn=${encodeURIComponent(t.title)}`;
              if (episode !== undefined && meta.files) {
                const hit = selectEpisode(meta.files, season, episode);
                if (hit && !is1080(t.title, hit.name)) return;
                if (hit) fileIdx = hit.fileIdx;
              }
            }
            addStream(
              {
                id: t.id,
                title: t.title,
                size: t.size,
                seeds: t.seeds,
                fileIdx,
                verified: fileIdx !== undefined,
                quality: t.quality,
              },
              magnet,
              "RuTracker",
              rank,
              relevance,
            );
          }),
        );
        if (found.length >= 5) break;
      }
    })();

    const extTask = (async () => {
      if (!(cfg.mask & 2)) return;

      const extQuality = (title: string): ForumQuality => {
        const lo = title.toLowerCase();
        if (lo.includes("2160") || lo.includes("4k") || lo.includes("uhd"))
          return "uhd";
        if (
          lo.includes("1080") ||
          lo.includes("fullhd") ||
          lo.includes("full hd")
        )
          return "hd";
        if (lo.includes("720") || lo.includes("dvd")) return "dvd";
        return "sd";
      };

      if (wrestling) {
        const brandM = info.title.match(/^(wwe|wwf|aew|tna|roh|njpw)\b/i);
        const extResults = await extSearchWithMagnets(
          brandM ? brandM[1].toLowerCase() : info.title,
          {
            only1080, max: 30,
            filter: (t) => {
              const r = effectiveRank(t.title);
              return Number.isFinite(r) ? r : null;
            },
          },
        );
        for (const { torrent: t, magnet } of extResults) {
          if (!magnet) continue;
          addStream(
            { ...t, quality: extQuality(t.title) },
            magnet,
            "EXT.to",
            t.rank ?? 0,
          );
        }
      } else {
        let extResults = await extSearchWithMagnets(info.title, {
          only1080,
          max: 15,
          season,
          episode,
          imdbId,
        });
        const mergeExtResults = (...lists: Array<typeof extResults>) => {
          const merged = new Map<string, (typeof extResults)[number]>();
          for (const list of lists) {
            for (const item of list) {
              const prev = merged.get(item.torrent.id);
              const itemRank = item.torrent.rank ?? Infinity;
              const prevRank = prev?.torrent.rank ?? Infinity;
              if (
                !prev ||
                itemRank < prevRank ||
                (itemRank === prevRank && item.torrent.seeds > prev.torrent.seeds) ||
                (!prev.magnet && item.magnet)
              ) {
                merged.set(item.torrent.id, item);
              }
            }
          }
          return [...merged.values()];
        };
        const bestExtRank = (list: typeof extResults) =>
          episode === undefined
            ? Infinity
            : list.reduce(
                (best, item) => Math.min(best, item.torrent.rank ?? Infinity),
                Infinity,
              );

        // O show-page do EXT.to às vezes devolve só packs/temporadas, enquanto a
        // pesquisa normal por texto já lista o episódio individual recém-saído.
        // Quando não houver hit de episódio (rank 0/0.5), faz-se uma 2.ª busca
        // por texto e juntam-se os resultados sem duplicados.
        if (episode !== undefined && Date.now() < end && bestExtRank(extResults) > 0.5) {
          const titleSearchResults = await extSearchWithMagnets(info.title, {
            only1080,
            max: 15,
            season,
            episode,
            pages: 2,
          });
          extResults = mergeExtResults(extResults, titleSearchResults);
        }
        if (
          Date.now() < end &&
          (
            extResults.filter((r) => is1080(r.torrent.title)).length < 3 ||
            (episode !== undefined && bestExtRank(extResults) > 0.5)
          ) &&
          info.originalTitle &&
          info.originalTitle !== info.title
        ) {
          const altResults = await extSearchWithMagnets(info.originalTitle, {
            only1080,
            max: 15,
            season,
            episode,
          });
          extResults = mergeExtResults(extResults, altResults);
          if (episode !== undefined && Date.now() < end && bestExtRank(extResults) > 0.5) {
            const altTitleSearchResults = await extSearchWithMagnets(info.originalTitle, {
              only1080,
              max: 15,
              season,
              episode,
              pages: 2,
            });
            extResults = mergeExtResults(extResults, altTitleSearchResults);
          }
        }
        for (const { torrent: t, magnet } of extResults) {
          if (!magnet) continue;
          addStream(
            { ...t, quality: extQuality(t.title) },
            magnet,
            "EXT.to",
            t.rank ??
              (season !== undefined ? rankTitle(t.title, season, episode) : 0),
            relevanceScore(t.title, relevantTitles),
          );
        }
      }
    })();
    const nyTask = (async () => {
      if (!(cfg.mask & 8)) return;
      // ─── Nyaa (nyaa.si) — fonte pública de anime ───────────────────────────
      // Pesquisa por título (inclui variante SxxEyy) e só aceita resultados
      // cujo título corresponda ao pedido. O rank de anime entende a numeração
      // absoluta ("Show - 1158"), que o rankTitle genérico não reconhece.
      try {
        const epTag =
          season !== undefined && episode !== undefined
            ? `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`
            : "";
        const nyaaQueries = Array.from(
          new Set(
            [
              epTag ? `${info.title} ${epTag}` : "",
              info.title,
              info.originalTitle ?? "",
              info.title.split(/\s*[:—–-]\s*/)[0],
            ]
              .map((s) => s.trim())
              .filter((s) => s.length >= 2),
          ),
        ).slice(0, 4);
        const seenNyaa = new Set<string>();
        for (const nq of nyaaQueries) {
          if (Date.now() >= end) break;
          const nres = await searchNyaa(nq, { max: 30, category: "1_0", sort: "seeders" });
          for (const t of nres) {
            if (!is1080(t.title) || seenNyaa.has(t.hash)) continue;
            seenNyaa.add(t.hash);
            // Títulos curtos de anime: impedir que um spin-off ou título de episódio
            // se faça passar pela série principal (ex.: Dark Machine vs Dark).
            const release = normalizeTitle(
              t.title.replace(/^(?:\s*\[[^\]]+\]\s*)+/, ""),
            );
            if (
              ![info.title, info.originalTitle].some((name) => {
                if (!name) return false;
                const n = normalizeTitle(name);
                if (!n) return false;
                if (n.split(" ").length > 3)
                  return isRelevantTitle(t.title, [name]);
                return (
                  release === n ||
                  (release.startsWith(n + " ") &&
                    /^(?:\d+(?:v\d+)?\b|s\d|e\d|season\b|complete\b|bd\b|web\b|bluray\b|multi\b)/.test(
                      release.slice(n.length + 1),
                    ))
                );
              })
            )
              continue;
            const rank =
              season !== undefined
                ? rankNyaaTitle(t.title, season, episode)
                : 0;
            if (!Number.isFinite(rank)) continue;
            addStream(
              { id: t.viewId, title: t.title, size: t.size, seeds: t.seeds },
              t.magnet,
              "Nyaa",
              rank,
              relevanceScore(t.title, relevantTitles),
            );
            if (found.length >= 15) break;
          }
          if (found.length >= 10) break;
        }
      } catch (e) {
        console.log("[nyaa] erro:", e);
      }
    })();
    const btTask = (async () => {
      if (!(cfg.mask & 4)) return;
      // ─── BTDig (btdig.com) — fallback quando há poucos resultados ──────────
      // Se RuTracker + EXT.to não chegaram a 5 streams (ex.: lançamento
      // estrangeiro indexado só pelo nome original), pesquisa-se a DHT via
      // btdig.com, que devolve magnets diretos. O btdig não reporta seeds.
      const MIN_RESULTS = 5;
      if (found.length < MIN_RESULTS) {
        const wordsOf = (s: string) =>
          s
            .toLowerCase()
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .split(/[^a-z0-9]+/)
            .filter((w) => w.length >= 4);
        const titleWords = new Set([
          ...wordsOf(info.title),
          ...wordsOf(info.originalTitle ?? ""),
        ]);
        const matchesTitleWords = (t: string) => {
          const tt = t.toLowerCase().normalize("NFD");
          for (const w of titleWords) if (tt.includes(w)) return true;
          return false;
        };
        // Queries curtas: preferir uma variante específica do episódio
        // ("Título S02E10") e cair para o nome simples se necessário, sem
        // exagerar no nº de pesquisas para não disparar o rate-limit.
        const btQueries: string[] = [];
        const pushBtQuery = (value: string) => {
          const q = value.trim();
          if (q.length >= 3 && !btQueries.includes(q)) btQueries.push(q);
        };
        const epTag =
          season !== undefined && episode !== undefined
            ? `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`
            : "";
        const maxBtQueries = epTag ? 3 : 2;
        for (const cand of [info.title, info.originalTitle ?? ""]) {
          const c = (cand ?? "").trim();
          if (c.length < 3) continue;
          if (epTag) pushBtQuery(`${c} ${epTag}`);
          pushBtQuery(c);
          if (btQueries.length >= maxBtQueries) break;
        }
        for (const q of btQueries.length ? btQueries : queries.slice(0, 1)) {
          if (Date.now() >= end) break;
          const btResults = await searchBtdig(q, {
            max: 10,
            pages: 2,
            order: 2, // data: lançamentos recentes primeiro
            phrase: true, // "termo termo": só títulos com as palavras juntas
            // 1 tab partilhada, 1 pesquisa de cada vez (sem abrir dezenas de tabs)
            viaBrowser: (qq, oo, pp) => btdigViaBrowser(qq, oo, pp),
          });
          let kept = 0;
          for (const t of btResults) {
            const rank =
              season !== undefined
                ? rankTitle(t.title, season, episode)
                : matchesTitleWords(t.title)
                  ? 0
                  : Infinity;
            if (!Number.isFinite(rank)) {
              console.log(
                `[btdig] rejeitado rank=${rank}: ${t.title.slice(0, 100)}`,
              );
              continue;
            }
            // fileIdx a partir do "excerpt" do btdig. ATENÇÃO: o btdig mostra
            // apenas uma AMOSTRA dos ficheiros (3-5 de um torrent que pode ter
            // centenas), pelo que o índice só é fiável se o torrent tiver
            // poucos ficheiros. Se o torrent tiver mais ficheiros do que o
            // excerpt mostra, o índice pode apontar para outro ficheiro — nesse
            // caso NÃO se marca como verificado, para que o passo de
            // revalidação por infoHash volte a confirmar o ficheiro certo.
            let fileIdx: number | undefined;
            let fileIdxTrusted = false;
            if (episode !== undefined && t.files?.length) {
              const hit = selectEpisode(
                t.files.map((name) => ({ name, size: 0 })),
                season,
                episode,
              );
              if (hit) {
                if (!is1080(t.title, t.files[hit.fileIdx])) continue;
                fileIdx = hit.fileIdx;
                // fiável só se o excerpt cobrir o torrent todo
                fileIdxTrusted =
                  t.filesTotal === undefined || t.filesTotal <= t.files.length;
                console.log(
                  `[btdig] S${season ?? "?"}E${episode} -> #${fileIdx} ${t.files[fileIdx].slice(0, 80)}` +
                    (fileIdxTrusted
                      ? ""
                      : ` (excerpt parcial: ${t.files.length}/${t.filesTotal} — não verificado)`),
                );
              }
            }
            addStream(
              {
                id: t.id,
                title: t.title,
                size: t.size,
                seeds: t.seeds,
                fileIdx,
                verified: fileIdx !== undefined && fileIdxTrusted,
              },
              t.magnet,
              "BTDig",
              rank,
            );
            kept++;
            if (found.length >= 15) break;
          }
          console.log(
            `[btdig] q="${q}" resultados=${btResults.length} aceites=${kept}`,
          );
          if (found.length >= MIN_RESULTS) break;
        }
      }
    })();
    await withTimeout(
      Promise.allSettled([rtTask, extTask, nyTask, btTask]),
      DEADLINE_MS,
    );

    // ─── Magnets manuais (custom-magnets.json) ─────────────────────────────
    // Lançamentos que as fontes não encontram (ex.: WWE Sunday Night's Main
    // Event). O título vem do &dn= do magnet; o rank decide se corresponde
    // ao episódio pedido (por data ou por número, como nas outras fontes).
    if (wrestling) {
      const custom =
        (customMagnetsJson as { magnets: { magnet: string }[] }).magnets ?? [];
      for (const { magnet } of custom) {
        const dn = safeDecode(magnet.match(/[?&]dn=([^&]+)/)?.[1] ?? "")
          .replace(/\.(mkv|mp4|avi|ts|mov)$/i, "")
          .replace(/\./g, " ");
        if (!dn) continue;
        let rank = effectiveRank(dn);
        if (!Number.isFinite(rank) && wrestlingNumberFallback) {
          rank = wrestlingNumberFallback(dn);
        }
        if (!Number.isFinite(rank)) {
          console.log(`[custom] ignorado (não corresponde ao pedido): ${dn}`);
          continue;
        }
        addStream(
          { id: "custom", title: dn, size: "—", seeds: 0 },
          magnet,
          "Manual",
          rank,
        );
      }
    }

    // ─── fileIdx: episódio certo dentro de packs ────────────────────────────
    // Packs de anime/temporada têm dezenas de ficheiros; sem `fileIdx` o
    // Stremio escolhe um ficheiro qualquer (normalmente o maior). Vai-se buscar
    // a lista de ficheiros do torrent e descobre-se o índice do episódio pedido.
    if (episode !== undefined) {
      // Verifica apenas torrents que PARECEM packs — episódios individuais
      // ("S05E08", "5x08") já trazem o ficheiro certo e não precisam de
      // fileIdx (verificar todos tornava a resposta muito lenta).
      const epPat = new RegExp(
        `(?:^|[^0-9a-z])(?:s0?\\d{1,2}e|\\d+x)?0*${episode}(?![0-9])`,
        "i",
      );
      const packPat =
        /season|complete|pack|batch|temporada|collection|сезон|episodes?\s*\d/i;
      const looksPack = (title: string) => {
        const t = title.toLowerCase();
        // "S05E08" / "5x08" → torrent do episódio pedido, verificação desnecessária
        if (
          season !== undefined &&
          new RegExp(`s0?${season}e0*${episode}(?![0-9])`).test(t)
        )
          return false;
        // Marca EXPLÍCITA de outra temporada ("S03E02" quando se pede S01) —
        // o título já diz que não é o episódio pedido; não vale a pena gastar
        // um pedido ao ext.to só para descobrir isso.
        const other = t.match(/\bs0?(\d{1,2})\s*e0*(\d{1,2})(?![0-9])/g);
        if (
          other?.some((m) => {
            const [s] = m.replace(/^s/i, "").split(/e/i).map(Number);
            return season !== undefined ? s !== season : true;
          })
        )
          return false;
        return packPat.test(t) || !epPat.test(t.replace(/\[[^\]]*\]/g, " "));
      };

      const candidates = found
        // só a 1.ª linha (título): a 2.ª traz "5.2 GB" e o "2" do tamanho
        // fazia o epPat casar e excluir packs válidos da verificação
        .filter((s) => s.infoHash && looksPack(s.title.split("\n")[0]))
        // já verificado no caminho rápido (magnet+fileIdx do .torrent)
        .filter((s) => !s.verified)
        .sort((a, b) => bySeeds(a, b) || a.rank - b.rank)
        .slice(0, 10);

      // todos os candidatos em PARALELO, com prazo — em série chegava a 60s
      await withTimeout(
        Promise.all(
          candidates.map(async (s) => {
            let hit =
              s.source === "RuTracker" && s.torrentId
                ? await getEpisodeFile(s.torrentId, episode, season)
                : s.source === "EXT.to" && s.torrentId
                  ? await extGetEpisodeFile(
                      s.torrentId,
                      episode,
                      s.extPath,
                      season,
                    )
                  : s.source === "Nyaa" && s.torrentId
                    ? await getNyaaEpisodeFile(
                        s.infoHash!,
                        s.torrentId,
                        episode,
                        season,
                      )
                    : await getEpisodeFileByInfoHash(
                        s.infoHash!,
                        episode,
                        season,
                      );
            // ext.to sem lista de ficheiros (página sem #torrent_files): tentar
            // os metadados por infoHash antes de desistir.
            if (!hit && s.infoHash)
              hit = await getEpisodeFileByInfoHash(s.infoHash, episode, season);
            if (hit) {
              (
                s as StreamItem & { fileIdx?: number; verified?: boolean }
              ).fileIdx = hit.fileIdx;
              (s as StreamItem & { verified?: boolean }).verified = true;
              s.episodeFile = hit.fileName;
              s.title = `${s.title}\n\u2705 ${hit.fileName}`;
              console.log(
                `[fileIdx] ${s.source} ${s.infoHash?.slice(0, 8)} S${season ?? "?"}E${episode} -> #${hit.fileIdx} ${hit.fileName}`,
              );
            } else {
              s.title = `${s.title}\n\u26a0\ufe0f pack — episódio não identificado`;
              console.log(
                `[fileIdx] ${s.source} ${s.infoHash?.slice(0, 8)} S${season ?? "?"}E${episode} -> não encontrado`,
              );
            }
          }),
        ),
        2600,
      );
    }

    const streams = found
      .filter(s =>
        id.startsWith("wwe-")
          ? isWweQuality(s.title.split("\n")[0], s.episodeFile)
          : is1080(s.title.split("\n")[0], s.episodeFile),
      )
      .sort((a, b) => {
        const diff = bySeeds(a, b);
        if (diff) return diff;
        // com episódio pedido, streams com o ficheiro identificado vêm primeiro
        const va = (a as StreamItem & { verified?: boolean }).verified ? 0 : 1;
        const vb = (b as StreamItem & { verified?: boolean }).verified ? 0 : 1;
        if (va !== vb) return va - vb;
        // 1) rank do episódio/temporada (menor = melhor)
        if (a.rank !== b.rank) return a.rank - b.rank;
        // 2) relevância do título (mais próximo do título pedido = melhor)
        const ra = a.relevance ?? 0;
        const rb = b.relevance ?? 0;
        if (ra !== rb) return rb - ra;
        // 3) qualidade do fórum (UHD > HD > DVD > SD)
        const qa = a.qualityOrder ?? 0;
        const qb = b.qualityOrder ?? 0;
        if (qa !== qb) return qb - qa;
        return a.title.localeCompare(b.title);
      })
      .map((s) => {
        const { name, title, infoHash, url, sources, fileIdx, quality } =
          s as StreamItem & { fileIdx?: number };
        return {
          name,
          seeds: s.seeds,
          size: s.size,
          title,
          ...(infoHash ? { infoHash } : { url }),
          ...(sources?.length ? { sources } : {}),
          ...(fileIdx !== undefined ? { fileIdx } : {}),
          ...(quality ? { quality } : {}),
        };
      });

    return NextResponse.json({ streams }, { headers: CORS });
  } catch (e) {
    console.error("stream error", e);
    return NextResponse.json({ streams: [] }, { headers: CORS });
  }
}
