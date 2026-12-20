import * as cheerio from "cheerio";
import {
  RUTRACKER_BASE,
  open,
  login as browserLogin,
  checkRuTracker as checkBrowser,
  isLoggedIn,
  downloadTorrentFile,
} from "./browser";
import { parseTorrentFiles, infoHashOfTorrent, selectEpisode, type TorrentFile } from "./torrentfiles";
import {
  forumQuality,
  isHDForum,
  QUALITY_ORDER,
  type ForumQuality,
} from "./groups";

export { RUTRACKER_BASE };

// Último fetch para diagnóstico (usado pela route /test?action=search)
let lastFetchInfo: { url?: string; ok?: boolean; len?: number; torTbl?: boolean; challenge?: boolean } | undefined;

export function lastFetch() {
  return lastFetchInfo;
}

// ─── Public API ─────────────────────────────────────────────────────────────

// NOTA: a lista de fóruns "HD" deixou de ser fixa — vem de groups.json
// (fóruns-folha curados, com a qualidade deduzida do nome do fórum).

export async function login(
  username: string,
  password: string
): Promise<boolean> {
  return browserLogin(username, password);
}

export async function checkRuTracker() {
  return checkBrowser();
}

export interface RuTrackerTorrent {
  id: string;
  title: string;
  size: string;
  sizeBytes: number;
  seeds: number;
  leeches: number;
  category: string;
  forumId?: string;
  quality?: ForumQuality;
  magnetLink?: string;
  infoHash?: string;
}

export interface SearchOptions {
  /** Fóruns-FOLHA a filtrar (f[]). Vazio = sem filtro. */
  forumIds?: string[];
  /** Manter só resultados cujo título indica 1080/4K nos fóruns HD. */
  only1080?: boolean;
  /** Ordenar por data de registo, mais recentes primeiro. */
  newestFirst?: boolean;
  /** Tipo de conteúdo — define como a qualidade do fórum é interpretada. */
  kind?: "movie" | "series";
  /** Nº de páginas (25 resultados por página) a percorrer. */
  pages?: number;
  /** Limite máximo de resultados devolvidos. */
  limit?: number;
}

/**
 * Pesquisa no RuTracker (tracker.php?nm=…&f[]=…&start=…).
 *
 * O RuTracker pagina com `start=` (25 resultados por página). Percorremos
 * várias páginas para não perder lançamentos (um título matches em várias
 * páginas quando há muitos resultados), e paramos assim que uma página vem
 * vazia — para conjuntos pequenos as páginas seguintes não existem.
 */
const searchCache = new Map<string, { t: number; v: RuTrackerTorrent[] }>();
const searchInflight = new Map<string, Promise<RuTrackerTorrent[]>>();
const SEARCH_TTL = 5 * 60 * 1000;
const SEARCH_EMPTY_TTL = 30 * 1000;

async function runSearch(
  query: string,
  opts: SearchOptions = {}
): Promise<RuTrackerTorrent[]> {
  const kind = opts.kind ?? "movie";
  const maxPages = Math.max(1, Math.min(opts.pages ?? 2, 5));
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 200));
  const perPage = 25;

  const out: RuTrackerTorrent[] = [];
  const seen = new Set<string>();

  for (let page = 0; page < maxPages; page++) {
    const start = page * perPage;
    const params = new URLSearchParams();
    params.set("nm", query);
    if (opts.forumIds?.length) {
      for (const f of opts.forumIds) params.append("f[]", f);
    }
    if (opts.newestFirst) {
      params.set("o", "10"); // «когда зарегистрирован»
      params.set("s", "2"); // descendente
    }
    if (start > 0) params.set("start", String(start));

    const url = `${RUTRACKER_BASE}/tracker.php?${params}`;
    const html = await open(url, 30_000);
    if (!html) {
      lastFetchInfo = { url, ok: false };
      break;
    }
    lastFetchInfo = {
      url,
      ok: true,
      len: html.length,
      torTbl: html.includes("tor-tbl"),
      challenge: /Um momento|Just a moment|Один момент|Executando verifica/.test(html.slice(0, 3000)),
    };

    const rows = parseResults(html, opts.only1080 ?? false, kind);
    if (rows.length === 0) break; // página vazia → não há mais resultados

    let added = 0;
    for (const r of rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
      added++;
      if (out.length >= limit) break;
    }
    if (out.length >= limit) break;
    // A página devolveu menos resultados do que o limite → não há página seguinte.
    if (rows.length < perPage) break;
    if (added === 0) break;
  }

  return out;
}

export function search(
  query: string,
  opts: SearchOptions = {}
): Promise<RuTrackerTorrent[]> {
  const key = [
    query,
    opts.forumIds?.join(",") ?? "",
    opts.only1080 ? 1 : 0,
    opts.newestFirst ? 1 : 0,
    opts.kind ?? "",
    opts.pages ?? "",
    opts.limit ?? "",
  ].join("|");

  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.t < (hit.v.length ? SEARCH_TTL : SEARCH_EMPTY_TTL)) {
    return Promise.resolve(hit.v);
  }

  const running = searchInflight.get(key);
  if (running) return running;

  const run = runSearch(query, opts)
    .then((v) => {
      searchCache.set(key, { t: Date.now(), v });
      for (const r of v) {
        if (!titleCache.has(r.id)) {
          titleCache.set(r.id, { t: Date.now(), v: { title: r.title, description: "" } });
        }
      }
      if (searchCache.size > 200) {
        const now = Date.now();
        for (const [k, e] of searchCache) {
          if (now - e.t > SEARCH_TTL) searchCache.delete(k);
        }
        if (searchCache.size > 300) searchCache.clear();
      }
      return v;
    })
    .finally(() => {
      searchInflight.delete(key);
    });

  searchInflight.set(key, run);
  return run;
}

export async function getMagnet(torrentId: string): Promise<string | null> {
  const html = await open(`${RUTRACKER_BASE}/viewtopic.php?t=${torrentId}`);
  if (!html) return null;
  const $ = cheerio.load(html);
  return $('a[href^="magnet:"]').first().attr("href") ?? null;
}

const titleCache = new Map<string, { t: number; v: { title: string; description: string } }>();
const TITLE_TTL = 10 * 60 * 1000;

/** Título (e descrição curta) de um tópico do RuTracker — para metas do catálogo WWE. */
export async function getTorrentTitle(
  torrentId: string
): Promise<{ title: string; description: string } | null> {
  const hit = titleCache.get(torrentId);
  if (hit && Date.now() - hit.t < TITLE_TTL) return hit.v;

  const html = await open(`${RUTRACKER_BASE}/viewtopic.php?t=${torrentId}`, 30_000);
  if (!html) return null;
  const $ = cheerio.load(html);
  const title =
    $("h1.entry-title").first().text().trim() ||
    $("h1").first().text().trim() ||
    $("#topic-title").first().text().trim();
  if (!title) return null;
  const description = $(".post_body").first().text().replace(/\s+/g, " ").trim().slice(0, 400);
  const v = { title, description };
  titleCache.set(torrentId, { t: Date.now(), v });
  if (titleCache.size > 500) titleCache.clear();
  return v;
}

// ─── Lista de ficheiros (fileIdx) ────────────────────────────────────────────
// Para packs (anime/temporadas) o Stremio precisa de saber QUAL ficheiro do
// torrent corresponde ao episódio pedido (campo `fileIdx` do stream).

const fileListCache = new Map<string, TorrentFile[] | null>();

export interface TorrentMeta {
  hash: string;
  files: TorrentFile[] | null;
}

const metaCache = new Map<string, TorrentMeta>();

/**
 * infoHash + lista de ficheiros a partir do .torrent do RuTracker (dl.php).
 * Faz-se por HTTP autenticado (cookies da sessão), sem abrir páginas no
 * browser — é isto que mantém o caminho `tt-` (Nuvio/Stremio) rápido.
 */
export async function getTorrentMeta(topicId: string): Promise<TorrentMeta | null> {
  const hit = metaCache.get(topicId);
  if (hit) return hit;
  const buf = await downloadTorrentFile(topicId);
  if (!buf) return null;
  const hash = infoHashOfTorrent(buf);
  if (!hash) return null;
  const files = parseTorrentFiles(buf);
  const v: TorrentMeta = { hash, files };
  metaCache.set(topicId, v);
  if (metaCache.size > 500) metaCache.clear();
  if (files && !fileListCache.has(topicId)) fileListCache.set(topicId, files);
  return v;
}

export async function getTorrentFileList(
  topicId: string
): Promise<TorrentFile[] | null> {
  const cached = fileListCache.get(topicId);
  if (cached) return cached;
  const buf = await downloadTorrentFile(topicId);
  const files = buf ? parseTorrentFiles(buf) : null;
  if (files) {
    fileListCache.set(topicId, files);
    if (fileListCache.size > 500) {
      // cache simples: limpar tudo quando cresce demasiado
      fileListCache.clear();
    }
  }
  return files;
}

/**
 * Índice do ficheiro do episódio pedido dentro do torrent (para `fileIdx`).
 * Devolve null se não for possível determinar (torrent único, sem lista,
 * sem número do episódio nos nomes…).
 */
export async function getEpisodeFile(
  topicId: string,
  episode: number,
  season?: number
): Promise<{ fileIdx: number; fileName: string } | null> {
  const files = await getTorrentFileList(topicId);
  if (!files) return null;
  // Usar selectEpisode (com temporada) para não escolher o mesmo episódio da
  // temporada 1 num pack completo ("S01-S05").
  const hit = selectEpisode(files, season, episode);
  if (hit) return { fileIdx: hit.fileIdx, fileName: hit.name };
  console.log(
    `[fileIdx] RuTracker ${topicId} S${season ?? "?"}E${episode} — lista obtida (${files.length} ficheiros) mas nenhum casa: ${files
      .slice(0, 5)
      .map((f) => f.name.split("/").pop())
      .join(" | ")}`
  );
  return null;
}

// ─── Lista de ficheiros por infoHash (fontes externas) ──────────────────────
// Fallback para torrents sem dl.php do RuTracker: obtemos o .torrent por
// infoHash (cache de metadados) e usamos o mesmo parser + regra de episódio.

const hashListCache = new Map<string, TorrentFile[] | null>();

/**
 * Fontes de metadados por infoHash, por ordem de fiabilidade.
 * O itorrents devolve o .torrent completo (com a lista de ficheiros) sem
 * precisar de login; os restantes são redundantes para quando esse cair.
 */
const METADATA_SOURCES = [
  (h: string) => `https://itorrents.org/torrent/${h}.torrent`,
  (h: string) => `https://itorrents.org/torrent/${h.toUpperCase()}.torrent`,
  (h: string) => `https://torrentsave.com/torrent/${h}`,
  (h: string) => `https://www.torrentdownloads.pro/torrent/${h}.torrent`,
];

export async function getTorrentFileListByInfoHash(
  infoHash: string
): Promise<TorrentFile[] | null> {
  if (hashListCache.has(infoHash)) return hashListCache.get(infoHash) ?? null;
  let files: TorrentFile[] | null = null;
  const hash = infoHash.toUpperCase();
  for (const src of METADATA_SOURCES) {
    const url = src(hash);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6_000) });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      files = parseTorrentFiles(buf);
      if (files) break;
    } catch {
      files = null;
    }
    if (files) break;
  }
  if (files) {
    hashListCache.set(infoHash, files);
    if (hashListCache.size > 500) hashListCache.clear();
  }
  return files;
}

/**
 * Igual a getEpisodeFile, mas para torrents de fontes sem dl.php (EXT.to…):
 * descarrega os metadados pelo infoHash e identifica o ficheiro do episódio.
 */
export async function getEpisodeFileByInfoHash(
  infoHash: string,
  episode: number,
  season?: number
): Promise<{ fileIdx: number; fileName: string } | null> {
  const files = await getTorrentFileListByInfoHash(infoHash);
  if (!files) {
    console.log(`[fileIdx] ${infoHash.slice(0, 8)} — sem lista de ficheiros (nenhum cache de metadados devolveu o .torrent)`);
    return null;
  }
  const hit = selectEpisode(files, season, episode);
  if (hit) return { fileIdx: hit.fileIdx, fileName: hit.name };
  console.log(
    `[fileIdx] ${infoHash.slice(0, 8)} S${season ?? "?"}E${episode} — lista obtida (${files.length} ficheiros) mas nenhum casa: ${files
      .slice(0, 5)
      .map((f) => f.name.split("/").pop())
      .join(" | ")}`
  );
  return null;
}


export { isLoggedIn };

// ─── HTML parser ────────────────────────────────────────────────────────────

function parseResults(
  html: string,
  only1080: boolean,
  kind: "movie" | "series" = "movie"
): RuTrackerTorrent[] {
  const $ = cheerio.load(html);
  const rows: RuTrackerTorrent[] = [];

  $("#tor-tbl tbody tr").each((_, el) => {
    try {
      const $r = $(el);
      const link = $r.find("a.tLink");
      const title = link.text().trim();
      const href = link.attr("href") ?? "";
      const id = href.match(/t=(\d+)/)?.[1] ?? "";
      if (!id || !title) return;

      const categoryLink = $r.find("td.f-name-col a");
      const forumId = (categoryLink.attr("href") ?? "").match(/f=(\d+)/)?.[1] ?? "";
      const quality = forumQuality(forumId, kind);
      const lo = title.toLowerCase();

      if (only1080 && isHDForum(forumId, kind)) {
        // Fóruns HD/UHD exigem a marca de alta definição no título.
        if (
          !lo.includes("1080") &&
          !lo.includes("fullhd") &&
          !lo.includes("full hd") &&
          !lo.includes("4k") &&
          !lo.includes("2160") &&
          !lo.includes("uhd")
        )
          return;
      } else if (only1080 && forumId && !isHDForum(forumId, kind)) {
        // Fóruns SD/DVD: isentos da exigência "1080"; excluir só qualidade má.
        if (/\bcam\b|camrip|telesync|\bts\b|screener|\bscr\b/i.test(lo)) return;
      }

      const sizeTd = $r.find("td.tor-size");
      let sizeBytes = parseInt(sizeTd.attr("data-ts_text") ?? "", 10);
      if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
        // fallback: texto visível da célula (ex.: "2.4 GB")
        sizeBytes = parseSizeToBytes(sizeTd.text().trim());
      }

      const seeds = parseInt(
        $r.find("td b.seedmed").first().text().trim() ||
          $r.find("td.seed").first().text().trim() ||
          "0",
        10
      );
      const leeches = parseInt(
        $r.find("td.leechmed").first().text().trim() ||
          $r.find("td.leech").first().text().trim() ||
          "0",
        10
      );

      const category = categoryLink.text().trim();

      rows.push({
        id,
        title,
        size: fmtBytes(sizeBytes),
        sizeBytes,
        seeds,
        leeches,
        category,
        forumId: forumId || undefined,
        quality,
      });
    } catch {
      /* skip */
    }
  });

  return rows.sort((a, b) => b.seeds - a.seeds);
}

// ─── Util ───────────────────────────────────────────────────────────────────

function fmtBytes(b: number): string {
  if (b <= 0) return "N/A";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(b) / Math.log(1024));
  return `${(b / 1024 ** i).toFixed(1)} ${u[i]}`;
}

// Converte "2.4 GB" / "700 MB" / "1,5GB" em bytes (0 se não reconhecer).
function parseSizeToBytes(s: string): number {
  const m = s.trim().match(/^([\d.,]+)\s*(B|KB|MB|GB|TB)$/i);
  if (!m) return 0;
  const v = parseFloat(m[1].replace(",", "."));
  const mult: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
  return Number.isFinite(v) ? Math.round(v * (mult[m[2].toUpperCase()] ?? 1)) : 0;
}

export function extractInfoHash(magnet: string): string | null {
  const hex = magnet.match(/btih:([a-fA-F0-9]{40})/i);
  if (hex) return hex[1].toLowerCase();
  const b32 = magnet.match(/btih:([A-Z2-7]{32})/i);
  if (b32) {
    const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = "";
    for (const c of b32[1].toUpperCase()) {
      const v = alpha.indexOf(c);
      if (v < 0) return null;
      bits += v.toString(2).padStart(5, "0");
    }
    let h = "";
    for (let i = 0; i + 4 <= bits.length; i += 4)
      h += parseInt(bits.slice(i, i + 4), 2).toString(16);
    return h;
  }
  return null;
}