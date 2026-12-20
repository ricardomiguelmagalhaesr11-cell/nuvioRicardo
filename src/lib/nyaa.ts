import * as cheerio from "cheerio";
import { parseTorrentFiles, selectEpisode, type TorrentFile } from "./torrentfiles";
import { rankTitle } from "./imdb";

// Nyaa.si - tracker publico de anime (nao requer login).
// A pesquisa usa o feed RSS oficial, que ja inclui o infoHash e os seeds;
// o magnet e construido localmente e o .torrent e usado so para obter a
// lista de ficheiros (packs) e escolher o episodio certo.

export const NYAA_BASE = process.env.NYAA_BASE || "https://nyaa.si";

const NYAA_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

export const NYAA_TRACKERS = [
  "http://nyaa.tracker.wf:7777/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://exodus.desync.com:6969/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://open.demonii.com:1337/announce",
];

export interface NyaaTorrent {
  /** infoHash (40 hex, minusculas). */
  hash: string;
  /** Id numerico da pagina (nyaa.si/view/<id>). */
  viewId: string;
  title: string;
  size: string;
  sizeBytes: number;
  seeds: number;
  leechers: number;
  category: string;
  magnet: string;
  torrentUrl: string;
  pubDate?: number;
}

export interface NyaaSearchOpts {
  max?: number;
  /** Categoria do Nyaa. "1_0" = todo o anime (por omissao). */
  category?: string;
  /** Ordenacao do feed. */
  sort?: "seeders" | "date";
  /** 0 = sem filtro, 2 = so uploads "trusted". */
  trustedOnly?: boolean;
}

export function nyaaMagnet(hash: string, title: string): string {
  const dn = encodeURIComponent(title);
  const trs = NYAA_TRACKERS.map((t) => `&tr=${encodeURIComponent(t)}`).join("");
  return `magnet:?xt=urn:btih:${hash}&dn=${dn}${trs}`;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function xmlField(item: string, tag: string): string {
  // Aceita atributos na tag de abertura (ex.: <guid isPermaLink="true">).
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i");
  const m = item.match(re);
  if (!m) return "";
  return decodeEntities(
    m[1].replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "")
  ).trim();
}

export function nyaaSizeBytes(raw: string): number {
  const m = raw.trim().match(/([\d.,]+)\s*([KMGTPE]?i?B)/i);
  if (!m) return 0;
  const num = parseFloat(m[1].replace(",", "."));
  if (!Number.isFinite(num)) return 0;
  const unit = m[2].toUpperCase();
  const mult: Record<string, number> = {
    B: 1,
    KB: 1e3,
    MB: 1e6,
    GB: 1e9,
    TB: 1e12,
    KIB: 1024,
    MIB: 1024 ** 2,
    GIB: 1024 ** 3,
    TIB: 1024 ** 4,
  };
  return Math.round(num * (mult[unit] ?? 1));
}

function parseRss(xml: string, max: number): NyaaTorrent[] {
  const out: NyaaTorrent[] = [];
  const items = xml.match(/<item>[\s\S]*?<\/item>/gi) ?? [];
  for (const it of items) {
    const hash = xmlField(it, "nyaa:infoHash").toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(hash)) continue;
    const title = xmlField(it, "title");
    if (!title) continue;
    const guid = xmlField(it, "guid");
    const link = xmlField(it, "link");
    // O viewId vem do <guid> (ou, em alternativa, do link .torrent).
    const viewId =
      guid.match(/\/view\/(\d+)/i)?.[1] ??
      link.match(/\/download\/(\d+)\.torrent/i)?.[1] ??
      "";
    if (!viewId) continue;
    const torrentUrl = /\/download\/\d+\.torrent/i.test(link)
      ? link
      : `${NYAA_BASE}/download/${viewId}.torrent`;
    const size = xmlField(it, "nyaa:size");
    const seeds = parseInt(xmlField(it, "nyaa:seeders") || "0", 10) || 0;
    const leechers = parseInt(xmlField(it, "nyaa:leechers") || "0", 10) || 0;
    const pub = Date.parse(xmlField(it, "pubDate") || "");
    out.push({
      hash,
      viewId,
      title,
      size,
      sizeBytes: nyaaSizeBytes(size),
      seeds,
      leechers,
      category: xmlField(it, "nyaa:category"),
      magnet: nyaaMagnet(hash, title),
      torrentUrl,
      ...(Number.isFinite(pub) ? { pubDate: pub } : {}),
    });
    if (out.length >= max) break;
  }
  return out;
}

const g = globalThis as typeof globalThis & {
  __nyaaCache?: Map<string, { at: number; data: NyaaTorrent[] }>;
};
function cache(): Map<string, { at: number; data: NyaaTorrent[] }> {
  if (!g.__nyaaCache) g.__nyaaCache = new Map();
  return g.__nyaaCache;
}

/**
 * Pesquisa no Nyaa via RSS. Nunca lanca - devolve [] em caso de erro.
 * Cache de 3 minutos para nao martelar o site em pedidos repetidos.
 */
export async function searchNyaa(
  query: string,
  opts: NyaaSearchOpts = {}
): Promise<NyaaTorrent[]> {
  const q = query.trim();
  if (!q) return [];
  const max = opts.max ?? 20;
  const category = opts.category ?? "1_0";
  const sort = opts.sort ?? "seeders";
  const f = opts.trustedOnly ? 2 : 0;
  const url =
    `${NYAA_BASE}/?page=rss&q=${encodeURIComponent(q)}` +
    `&c=${encodeURIComponent(category)}&s=${sort}&o=desc&f=${f}`;

  const c = cache();
  const hit = c.get(url);
  if (hit && Date.now() - hit.at < 3 * 60 * 1000) return hit.data.slice(0, max);

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": NYAA_UA,
        Accept: "application/rss+xml,application/xml,text/xml,*/*",
      },
      signal: AbortSignal.timeout(5700),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const data = parseRss(xml, max);
    c.set(url, { at: Date.now(), data });
    if (c.size > 100) c.clear();
    return data;
  } catch (e) {
    console.error("nyaa search error:", e);
    return [];
  }
}

/**
 * Obtem os dados de um torrent pela pagina nyaa.si/view/<id>.
 * Aceita o id numerico ou o URL completo. Devolve null em caso de erro.
 */
export async function getNyaaById(viewIdOrUrl: string): Promise<NyaaTorrent | null> {
  const viewId = String(viewIdOrUrl).match(/(\d{3,})/)?.[1];
  if (!viewId) return null;
  const url = `${NYAA_BASE}/view/${viewId}`;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": NYAA_UA,
        Accept: "text/html,application/xhtml+xml,*/*",
      },
      signal: AbortSignal.timeout(5700),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const $ = cheerio.load(html);

    const magnetHref =
      $('a[href^="magnet:"]').first().attr("href") ??
      html.match(/href="(magnet:\?[^"]+)"/i)?.[1] ??
      "";
    const magnet = decodeEntities(magnetHref);
    const hash = magnet.match(/btih:([0-9a-f]{40})/i)?.[1]?.toLowerCase() ?? "";
    if (!hash) return null;

    const title =
      ($('meta[property="og:title"]').attr("content") ?? $("title").first().text())
        .replace(/\s*::\s*Nyaa\s*$/i, "")
        .trim() || `Nyaa ${viewId}`;

    const size =
      html.match(/File size:<\/div>\s*<div class="col-md-5">\s*([^<]+)</i)?.[1]?.trim() ??
      "";
    const seeds =
      parseInt(
        html.match(/Seeders:<\/div>\s*<div class="col-md-5">[\s\S]*?>(\d+)</i)?.[1] ?? "0",
        10
      ) || 0;
    const leechers =
      parseInt(
        html.match(/Leechers:<\/div>\s*<div class="col-md-5">[\s\S]*?>(\d+)</i)?.[1] ?? "0",
        10
      ) || 0;
    const category =
      html.match(/Category:<\/div>\s*<div class="col-md-5">\s*<a[^>]*>([^<]+)</i)?.[1]?.trim() ??
      "Anime";

    return {
      hash,
      viewId,
      title,
      size,
      sizeBytes: nyaaSizeBytes(size),
      seeds,
      leechers,
      category,
      magnet: magnet.startsWith("magnet:") ? magnet : nyaaMagnet(hash, title),
      torrentUrl: `${NYAA_BASE}/download/${viewId}.torrent`,
    };
  } catch (e) {
    console.error("nyaa getById error:", e);
    return null;
  }
}

// ─── Lista de ficheiros (packs) ────────────────────────────────────────────
const fileListCache = new Map<string, TorrentFile[] | null>();

/** Lista de ficheiros de um torrent do Nyaa (pelo .torrent oficial). */
export async function getNyaaFileList(
  hash: string,
  viewId: string
): Promise<TorrentFile[] | null> {
  if (fileListCache.has(hash)) return fileListCache.get(hash) ?? null;
  let files: TorrentFile[] | null = null;
  try {
    const res = await fetch(`${NYAA_BASE}/download/${viewId}.torrent`, {
      headers: { "User-Agent": NYAA_UA },
      signal: AbortSignal.timeout(5700),
    });
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer());
      files = parseTorrentFiles(buf);
    }
  } catch (e) {
    console.error("nyaa file list error:", e);
  }
  fileListCache.set(hash, files);
  if (fileListCache.size > 300) fileListCache.clear();
  return files;
}

/** Indice (fileIdx) do ficheiro do episodio pedido dentro de um torrent do Nyaa. */
export async function getNyaaEpisodeFile(
  hash: string,
  viewId: string,
  episode: number,
  season?: number
): Promise<{ fileIdx: number; fileName: string } | null> {
  const files = await getNyaaFileList(hash, viewId);
  if (!files) return null;
  const hit = selectEpisode(files, season, episode);
  if (!hit) {
    console.log(
      `[fileIdx] Nyaa ${hash.slice(0, 8)} S${season ?? "?"}E${episode} - lista obtida (${files.length} ficheiros) mas nenhum casa: ${files
        .slice(0, 4)
        .map((f) => f.name.split("/").pop())
        .join(" | ")}`
    );
    return null;
  }
  return { fileIdx: hit.fileIdx, fileName: hit.name };
}

/**
 * Ranking de titulos do Nyaa. Usa a regra geral (SxxEyy, packs, temporadas) e
 * acrescenta o formato de anime com numeracao absoluta ("Show - 1158"), que o
 * rankTitle nao reconhece. So se aplica a 1.a temporada (ou serie sem temporada).
 */
export function rankNyaaTitle(
  title: string,
  season?: number,
  episode?: number
): number {
  const base = rankTitle(title, season, episode);
  if (Number.isFinite(base)) return base;
  if (episode === undefined) return base;
  if (season !== undefined && season !== 1) return base;

  // " - 05", " - 05v2", "_05", " 05 [" (numeracao absoluta de anime)
  const exact =
    title.match(/(?:^|[\s._-])-\s*0*(\d{1,4})(?:v\d+)?(?=[\s._[\]()]|$)/i) ??
    title.match(/(?:^|[\s._-])0*(\d{1,4})(?:v\d+)?\s*(?=\[|\()/i);
  if (exact && parseInt(exact[1], 10) === episode) return 0.5;

  // pack "001-012" / "01 ~ 12"
  const range = title.match(
    /(?:^|[\s._-])0*(\d{1,4})\s*[-~]\s*0*(\d{1,4})(?=[\s._[\]()]|$)/i
  );
  if (range) {
    const a = parseInt(range[1], 10);
    const b = parseInt(range[2], 10);
    if (a < 1900 && b < 1900 && episode >= Math.min(a, b) && episode <= Math.max(a, b)) {
      return 50;
    }
  }

  return base;
}
