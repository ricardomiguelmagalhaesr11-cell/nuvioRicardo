import * as cheerio from "cheerio";
import { createHash } from "crypto";
import { open, getContext } from "./browser";
import { rankTitle } from "./imdb";
import { parseTorrentFilesHtml } from "./extto-files";
import { selectEpisode, type TorrentFile } from "./torrentfiles";

// EXT Torrents (ext.to) é um agregador público: não requer login.
// O domínio principal pode estar bloqueado/atrás de Cloudflare; há mirrors
// oficiais (extto.com, ext2.to). Configurável via EXTTO_BASE.
export const EXTTO_BASE = process.env.EXTTO_BASE || "https://extto.com";

export interface ExtTorrent {
  id: string;
  title: string;
  size: string;
  sizeBytes: number;
  seeds: number;
  leeches: number;
  category: string;
  rank?: number;
  /** Caminho da página do torrent (ex.: "/the-bear-...-12564408/"). */
  path?: string;
}

export interface ExtSearchOpts {
  cat?: number;
  imdbId?: string;
  season?: number;
  episode?: number;
  only1080?: boolean;
  pages?: number;
  withAdult?: boolean;
  filter?: (t: ExtTorrent) => number | null;
}

const extSearchCache = new Map<string, { t: number; v: ExtResult[] }>();
const extSearchInflight = new Map<string, Promise<ExtResult[]>>();
const extCatalogCache = new Map<string, { t: number; v: ExtTorrent[] }>();
const extCatalogInflight = new Map<string, Promise<ExtTorrent[]>>();
const extMagnetCache = new Map<string, string>();
const extPathCache = new Map<string, string>();
const EXT_CACHE_TTL = 5 * 60 * 1000;
const EXT_EMPTY_TTL = 30 * 1000;

let cachedPageToken = "";
let cachedPageTokenAt = 0;
const TOKEN_TTL = 15 * 60 * 1000;

function rememberPaths(list: ExtTorrent[]) {
  for (const t of list) {
    if (t.id && t.path) extPathCache.set(t.id, t.path);
  }
  if (extPathCache.size > 1500) extPathCache.clear();
}

function rememberMagnet(id: string, magnet: string) {
  if (!id || !magnet) return;
  extMagnetCache.set(id, magnet);
  if (extMagnetCache.size > 1500) extMagnetCache.clear();
}

async function gotoExt(page: import("playwright-core").Page, url: string) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 7500 });
  await waitCloudflare(page);
  await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
  await Promise.race([
    page.waitForSelector('.search-magnet-btn, a[href^="magnet:"], #torrent_files', { timeout: 6_000 }),
    page.waitForLoadState("networkidle", { timeout: 6_000 }),
  ]).catch(() => {});
  await page.waitForTimeout(250);
}

export function searchCatalog(
  query: string,
  opts: ExtSearchOpts & { max?: number } = {}
): Promise<ExtTorrent[]> {
  const key = [
    query.trim().toLowerCase(),
    opts.cat ?? "",
    opts.withAdult === false ? 0 : 1,
    opts.max ?? 40,
    opts.pages ?? 2,
  ].join("|");

  const hit = extCatalogCache.get(key);
  if (hit && Date.now() - hit.t < (hit.v.length ? EXT_CACHE_TTL : EXT_EMPTY_TTL)) {
    return Promise.resolve(hit.v);
  }

  const running = extCatalogInflight.get(key);
  if (running) return running;

  const p = runSearchCatalog(query, opts)
    .then((v) => {
      extCatalogCache.set(key, { t: Date.now(), v });
      if (extCatalogCache.size > 200) {
        const now = Date.now();
        for (const [k, e] of extCatalogCache) {
          if (now - e.t > EXT_CACHE_TTL) extCatalogCache.delete(k);
        }
        if (extCatalogCache.size > 300) extCatalogCache.clear();
      }
      return v;
    })
    .finally(() => {
      extCatalogInflight.delete(key);
    });

  extCatalogInflight.set(key, p);
  return p;
}

async function runSearchCatalog(
  query: string,
  opts: ExtSearchOpts & { max?: number } = {}
): Promise<ExtTorrent[]> {
  const max = opts.max ?? 40;
  const maxPages = Math.max(1, Math.min(opts.pages ?? 2, 3));
  const firstUrl = await buildUrl(query, opts);

  const ctx = await getContext();
  const page = await ctx.newPage();
  try {
    await gotoExt(page, firstUrl);
    const list = parseResults(await page.content());
    rememberPaths(list);

    if (maxPages > 1 && list.length < max && list.length > 0) {
      const seenIds = new Set(list.map((t) => t.id));
      for (let p = 2; p <= maxPages && list.length < max; p++) {
        const sep = firstUrl.includes("?") ? "&" : "?";
        await gotoExt(page, `${firstUrl}${sep}page=${p}`);
        const next = parseResults(await page.content());
        rememberPaths(next);
        let added = 0;
        for (const item of next) {
          if (seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          list.push(item);
          added++;
        }
        if (added === 0) break;
      }
    }

    list.sort((a, b) => b.seeds - a.seeds);
    return list.slice(0, max);
  } catch (e) {
    console.error("extto searchCatalog error:", e);
    return [];
  } finally {
    await page.close().catch(() => {});
  }
}

export async function getMagnetById(
  torrentId: string,
  path?: string
): Promise<string | null> {
  const cached = extMagnetCache.get(torrentId);
  if (cached) return cached;

  const ctx = await getContext();
  const page = await ctx.newPage();
  try {
    const resolvedPath = path ?? extPathCache.get(torrentId);
    const href = resolvedPath?.startsWith("/") ? resolvedPath : `/${resolvedPath ?? torrentId}/`;
    await gotoExt(page, `${EXTTO_BASE}${href}`);
    const html = await page.content();

    if (!extFileListCache.has(torrentId)) {
      const files = parseTorrentFilesHtml(html);
      if (files) {
        extFileListCache.set(torrentId, files);
        if (extFileListCache.size > 300) extFileListCache.clear();
      }
    }

    const $ = cheerio.load(html);
    const directMagnet = $('a[href^="magnet:"]').first().attr("href") ?? "";
    if (directMagnet) {
      rememberMagnet(torrentId, directMagnet);
      return directMagnet;
    }

    let { token, fromCache } = await ensureSearchPageToken(page);
    let sessid = await page.evaluate(
      () => document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ?? ""
    );

    if ((!sessid || !token) && fromCache) {
      cachedPageToken = "";
      cachedPageTokenAt = 0;
      token = await fetchSearchPageToken(page);
      fromCache = false;
      sessid = await page.evaluate(
        () => document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ?? ""
      );
    }

    if (!sessid || !token) return null;

    let magnet = await fetchMagnet(page, torrentId, sessid, token);
    if (!magnet && fromCache) {
      cachedPageToken = "";
      cachedPageTokenAt = 0;
      const freshToken = await fetchSearchPageToken(page);
      const freshSessid = await page.evaluate(
        () => document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ?? ""
      );
      if (freshToken && freshSessid) {
        magnet = await fetchMagnet(page, torrentId, freshSessid, freshToken);
      }
    }

    if (magnet) {
      rememberMagnet(torrentId, magnet);
      return magnet;
    }
    return null;
  } catch (e) {
    console.error("extto getMagnetById error:", e);
    return null;
  } finally {
    await page.close().catch(() => {});
  }
}

// ─── Search (via browser) ─────────────────────────────────────────────────

export async function search(
  query: string,
  opts: ExtSearchOpts = {}
): Promise<ExtTorrent[]> {
  const url = await buildUrl(query, opts);
  const html = await open(url);
  if (!html) return [];
  return isShowPage(url) ? parseShowResults(html) : parseResults(html);
}

// ─── Search + magnet na mesma página (reutiliza sessão/CSRF) ───────────────

export interface ExtResult {
  torrent: ExtTorrent;
  magnet?: string;
}

export function searchWithMagnets(
  query: string,
  opts: ExtSearchOpts & { max?: number } = {}
): Promise<ExtResult[]> {
  if (opts.filter) return runSearchWithMagnets(query, opts);

  const key = [
    query.trim().toLowerCase(),
    opts.cat ?? "",
    opts.imdbId ?? "",
    opts.season ?? "",
    opts.episode ?? "",
    opts.only1080 ? 1 : 0,
    opts.max ?? 15,
    opts.pages ?? 1,
  ].join("|");

  const hit = extSearchCache.get(key);
  if (hit && Date.now() - hit.t < (hit.v.length ? EXT_CACHE_TTL : EXT_EMPTY_TTL)) {
    return Promise.resolve(hit.v);
  }

  const running = extSearchInflight.get(key);
  if (running) return running;

  const p = runSearchWithMagnets(query, opts)
    .then((v) => {
      extSearchCache.set(key, { t: Date.now(), v });
      if (extSearchCache.size > 200) {
        const now = Date.now();
        for (const [k, e] of extSearchCache) {
          if (now - e.t > EXT_CACHE_TTL) extSearchCache.delete(k);
        }
        if (extSearchCache.size > 300) extSearchCache.clear();
      }
      return v;
    })
    .finally(() => {
      extSearchInflight.delete(key);
    });

  extSearchInflight.set(key, p);
  return p;
}

async function runSearchWithMagnets(
  query: string,
  opts: ExtSearchOpts & { max?: number } = {}
): Promise<ExtResult[]> {
  const max = opts.max ?? 15;
  const maxPages = Math.max(1, Math.min(opts.pages ?? 1, 3));

  const ctx = await getContext();
  const page = await ctx.newPage();
  try {
    const goto = (url: string) => gotoExt(page, url);

    const rankAndFilter = (list: ExtTorrent[]): ExtTorrent[] => {
      let out = list;
      if (opts.season !== undefined) {
        out = out
          .map((t) => ({ ...t, rank: rankTitle(t.title, opts.season, opts.episode) }))
          .filter((t) => Number.isFinite(t.rank))
          .sort((a, b) => (a.rank! - b.rank!) || b.seeds - a.seeds);
      }
      if (opts.only1080) {
        out = out.filter((t) => {
          const lo = t.title.toLowerCase();
          return (
            lo.includes("1080") ||
            lo.includes("fullhd") ||
            lo.includes("full hd") ||
            lo.includes("4k") ||
            lo.includes("2160") ||
            lo.includes("uhd")
          );
        });
      }
      if (opts.filter) {
        const kept: ExtTorrent[] = [];
        for (const t of out) {
          const r = opts.filter(t);
          if (r === null || !Number.isFinite(r)) continue;
          kept.push({ ...t, rank: t.rank ?? r });
        }
        kept.sort((a, b) => (a.rank! - b.rank!) || b.seeds - a.seeds);
        out = kept;
      }
      return out;
    };

    let showPage = false;
    let showSlug: string | null = null;
    let firstUrl: string;
    let alreadyLoaded = false;

    if (opts.imdbId && opts.season !== undefined) {
      const params = new URLSearchParams();
      params.set("imdb_id", opts.imdbId);
      if (opts.cat) params.set("cat", String(opts.cat));
      params.set("sort", "age");
      params.set("order", "desc");
      const browseUrl = `${EXTTO_BASE}/browse/?${params}`;
      await goto(browseUrl);
      showSlug = await page.evaluate(() => {
        for (const a of Array.from(document.querySelectorAll("a[href]"))) {
          const href = a.getAttribute("href") ?? "";
          if (/^\/[^/]+-s\d+\/?$/.test(href)) return href.replace(/\/+$/, "");
        }
        return null;
      });
      if (showSlug) {
        const p = new URLSearchParams();
        p.set("s", String(opts.season));
        if (opts.episode !== undefined) p.set("e", String(opts.episode));
        else p.set("completed", "1");
        firstUrl = `${EXTTO_BASE}${showSlug}?${p}`;
        showPage = true;
      } else {
        firstUrl = browseUrl;
        alreadyLoaded = true;
      }
    } else {
      firstUrl = await buildUrl(query, opts);
    }

    if (!alreadyLoaded) await goto(firstUrl);

    const parseCurrent = async (isShow: boolean) =>
      isShow ? parseShowResults(await page.content()) : parseResults(await page.content());

    let rawList = await parseCurrent(showPage);
    let torrents = rankAndFilter(rawList);

    if (!showPage && maxPages > 1 && torrents.length < max && rawList.length > 0) {
      const seenIds = new Set(rawList.map((t) => t.id));
      for (let p = 2; p <= maxPages && torrents.length < max; p++) {
        const sep = firstUrl.includes("?") ? "&" : "?";
        await goto(`${firstUrl}${sep}page=${p}`);
        const nextRaw = await parseCurrent(false);
        let added = 0;
        for (const item of nextRaw) {
          if (seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          rawList.push(item);
          added++;
        }
        torrents = rankAndFilter(rawList);
        if (added === 0) break;
      }
    }

    if (showPage && showSlug && opts.episode !== undefined && !torrents.length) {
      const p = new URLSearchParams();
      p.set("s", String(opts.season));
      p.set("completed", "1");
      await goto(`${EXTTO_BASE}${showSlug}?${p}`);
      torrents = rankAndFilter(await parseCurrent(true));
    }

    if (!torrents.length && query && opts.imdbId) {
      const params = new URLSearchParams();
      params.set("q", query);
      if (opts.withAdult !== false) params.set("with_adult", "1");
      params.set("sort", "seeds");
      params.set("order", "desc");
      params.set("user_sort", "1");
      await goto(`${EXTTO_BASE}/browse/?${params}`);
      torrents = rankAndFilter(parseResults(await page.content()));
    }

    rememberPaths(torrents);
    torrents = torrents.slice(0, max);
    if (!torrents.length) return [];

    const allCached = torrents.every((t) => extMagnetCache.has(t.id));
    if (allCached) {
      return torrents.map((t) => ({ torrent: t, magnet: extMagnetCache.get(t.id) }));
    }

    let { token, fromCache } = await ensureSearchPageToken(page);
    let sessid = await page.evaluate(
      () => document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ?? ""
    );

    if ((!sessid || !token) && fromCache) {
      cachedPageToken = "";
      cachedPageTokenAt = 0;
      token = await fetchSearchPageToken(page);
      fromCache = false;
      sessid = await page.evaluate(
        () => document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ?? ""
      );
    }

    if (!sessid || !token) return torrents.map((t) => ({ torrent: t }));

    const fetchBatch = async (
      list: ExtTorrent[],
      curSessid: string,
      curToken: string
    ): Promise<ExtResult[]> => {
      const out: ExtResult[] = [];
      const chunkSize = 3;
      for (let i = 0; i < list.length; i += chunkSize) {
        const chunk = list.slice(i, i + chunkSize);
        let fetchedInChunk = 0;
        let requestedInChunk = 0;
        const magnets = await Promise.all(
          chunk.map((t) => {
            const cached = extMagnetCache.get(t.id);
            if (cached) return Promise.resolve(cached);
            requestedInChunk++;
            return fetchMagnet(page, t.id, curSessid, curToken);
          })
        );
        for (let j = 0; j < chunk.length; j++) {
          const magnet = magnets[j];
          if (!magnet) continue;
          rememberMagnet(chunk[j].id, magnet);
          out.push({ torrent: chunk[j], magnet });
          fetchedInChunk++;
        }
        if (requestedInChunk > 0 && fetchedInChunk === 0) break;
        if (requestedInChunk > 0 && i + chunkSize < list.length) {
          await page.waitForTimeout(150);
        }
      }
      return out;
    };

    let out = await fetchBatch(torrents, sessid, token);
    if (!out.length && fromCache) {
      cachedPageToken = "";
      cachedPageTokenAt = 0;
      const freshToken = await fetchSearchPageToken(page);
      const freshSessid = await page.evaluate(
        () => document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ?? ""
      );
      if (freshToken && freshSessid) {
        out = await fetchBatch(torrents, freshSessid, freshToken);
      }
    }
    return out;
  } catch (e) {
    console.error("extto searchWithMagnets error:", e);
    return [];
  } finally {
    await page.close().catch(() => {});
  }
}

// ─── Magnet link (endpoint AJAX com HMAC) ──────────────────────────────────
// O endpoint /ajax/getSearchMagnet.php exige um `searchPageToken` válido, que
// só é injetado pelo servidor nas páginas de "show" de séries (…/?s=&e=).
// Nas páginas de browse (filmes / pesquisa por texto) o token não existe, pelo
// que buscamos o token numa página de show e injetamo-lo na página actual
// antes de pedir os magnets.

// Páginas de show candidatas para obter o searchPageToken (qualquer uma serve).
const SHOW_TOKEN_URLS =
  (process.env.EXTTO_TOKEN_PAGES ?? "https://extto.com/special-ops-lioness-s35546/?s=1&e=1")
    .split(",")
    .map((u) => u.trim())
    .filter(Boolean);

async function waitCloudflare(page: import("playwright-core").Page): Promise<boolean> {
  for (let i = 0; i < 6; i++) {
    const t = (await page.title().catch(() => "")) ?? "";
    if (t && !/just a moment|um momento|one moment|attention required|checking your browser/i.test(t)) {
      return true;
    }
    await page.waitForTimeout(750);
  }
  return false;
}

async function fetchSearchPageToken(
  page: import("playwright-core").Page
): Promise<string> {
  for (const url of SHOW_TOKEN_URLS) {
    try {
      await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 7500,
      });
      if (!(await waitCloudflare(page))) continue;
      const token = await page.evaluate(() => (window as any).searchPageToken ?? "");
      if (token) {
        cachedPageToken = token;
        cachedPageTokenAt = Date.now();
        return token;
      }
    } catch {
      /* tentar a próxima URL */
    }
  }
  return "";
}

async function ensureSearchPageToken(
  page: import("playwright-core").Page
): Promise<{ token: string; fromCache: boolean }> {
  const existing = await page.evaluate(() => (window as any).searchPageToken ?? "");
  if (existing) {
    cachedPageToken = existing;
    cachedPageTokenAt = Date.now();
    return { token: existing, fromCache: false };
  }

  if (cachedPageToken && Date.now() - cachedPageTokenAt < TOKEN_TTL) {
    await page.evaluate((t) => {
      (window as any).searchPageToken = t;
    }, cachedPageToken);
    return { token: cachedPageToken, fromCache: true };
  }

  const token = await fetchSearchPageToken(page);
  if (!token) return { token: "", fromCache: false };

  await page.evaluate((t) => {
    (window as any).searchPageToken = t;
  }, token);
  return { token, fromCache: false };
}

async function fetchMagnet(
  page: import("playwright-core").Page,
  torrentId: string,
  sessid: string,
  token: string
): Promise<string | null> {
  try {
    const timestamp = Math.floor(Date.now() / 1000);
    const hmac = createHash("sha256")
      .update(`${torrentId}|${timestamp}|${token}`)
      .digest("hex");

    return await page.evaluate(
      async ({ torrentId, sessid, timestamp, hmac }) => {
        const res = await fetch("/ajax/getSearchMagnet.php", {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "X-Requested-With": "XMLHttpRequest",
          },
          body: new URLSearchParams({
            torrent_id: String(torrentId),
            hash: "",
            name: "",
            timestamp: String(timestamp),
            hmac,
            sessid,
          }).toString(),
        });
        const data = await res.json();
        return data?.url ?? "";
      },
      { torrentId, sessid, timestamp, hmac }
    );
  } catch {
    return null;
  }
}

// ─── Lista de ficheiros do torrent (fileIdx) ────────────────────────────────
// A lista vem da própria página do torrent (`#torrent_files`); o parser está
// em extto-files.ts. Aqui fica só o fetch + cache, que precisa do browser.

// Cacheia a LISTA de ficheiros por torrent — NUNCA o `fileIdx` escolhido: o
// mesmo pack serve episódios diferentes e o resultado depende do episódio
// pedido. (Cachear o hit fazia o E2 devolver o ficheiro do E1.)
const extFileListCache = new Map<string, TorrentFile[] | null>();

/** Lista de ficheiros de um torrent do ext.to (pela página do torrent). */
export async function getTorrentFileList(
  id: string,
  path?: string
): Promise<TorrentFile[] | null> {
  const resolved = path ?? extPathCache.get(id);
  const key = resolved ? `${id}:${resolved}` : id;
  if (extFileListCache.has(key)) return extFileListCache.get(key) ?? null;
  if (extFileListCache.has(id)) return extFileListCache.get(id) ?? null;

  const href = resolved?.startsWith("/") ? resolved : `/${resolved ?? id}`;
  const html = await open(`${EXTTO_BASE}${href}`);
  const files = html ? parseTorrentFilesHtml(html) : null;

  extFileListCache.set(key, files);
  extFileListCache.set(id, files);
  if (extFileListCache.size > 300) extFileListCache.clear();
  return files;
}

/**
 * Índice (`fileIdx`) do ficheiro do episódio pedido dentro de um torrent do
 * ext.to. `path` é o href do torrent (ex.: "/the-bear-...-12564408/"); sem ele
 * tenta-se `/<id>/`, que o ext.to redireciona para a página canónica.
 */
export async function getEpisodeFile(
  id: string,
  episode: number,
  path?: string,
  season?: number
): Promise<{ fileIdx: number; fileName: string } | null> {
  const files = await getTorrentFileList(id, path);
  if (!files) return null;
  // selectEpisode com temporada: evita escolher E02 da S01 num pack completo.
  const hit = selectEpisode(files, season, episode);
  if (!hit) {
    console.log(
      `[fileIdx] EXT.to ${id} S${season ?? "?"}E${episode} — lista obtida (${files.length} ficheiros) mas nenhum casa: ${files
        .slice(0, 4)
        .map((f) => f.name.split("/").pop())
        .join(" | ")}`
    );
    return null;
  }
  return { fileIdx: hit.fileIdx, fileName: hit.name };
}

// ─── Helpers ───────────────────────────────────────────────────────────────

// Extrai o valor do bloco cuja etiqueta é "Size" (ex.: "4.7 GB").
// Não se pode usar span.last() na linha toda: há vários .add-block-wrapper
// (Size/Files/Age/...) e a ordem varia entre a página de browse e a de show.
function sizeTextOf($r: ReturnType<cheerio.CheerioAPI>): string {
  let size = "";
  $r.find(".add-block-wrapper").each((_, w) => {
    if (size) return;
    const $w = $r.find(w);
    const label = $w.children(".add-block").first().text().trim().toLowerCase();
    if (label !== "size") return;
    const val = $w.find("span").last().text().trim();
    size =
      val && !/^size$/i.test(val)
        ? val
        : $w.text().replace(/\s*\bsize\b\s*/i, " ").replace(/\s+/g, " ").trim();
  });
  return size;
}

async function buildUrl(query: string, opts: ExtSearchOpts): Promise<string> {
  // Série com temporada pedida: usa a página do show com ?s=&e=/&completed=1
  // (o ext.to filtra os torrents server-side). Sem temporada, browse por IMDb.
  if (opts.imdbId && opts.season !== undefined) {
    const slug = await resolveShowSlug(opts.imdbId, opts.cat);
    if (slug) {
      const params = new URLSearchParams();
      params.set("s", String(opts.season));
      if (opts.episode !== undefined) params.set("e", String(opts.episode));
      else params.set("completed", "1");
      return `${EXTTO_BASE}${slug}?${params}`;
    }
  }
  const params = new URLSearchParams();
  if (opts.imdbId) {
    params.set("imdb_id", opts.imdbId);
  } else {
    params.set("q", query);
  }
  if (opts.cat) params.set("cat", String(opts.cat));
  if (!opts.cat && !opts.imdbId && opts.withAdult !== false) {
    params.set("with_adult", "1");
  }
  params.set("sort", "seeds");
  params.set("order", "desc");
  params.set("user_sort", "1");
  return `${EXTTO_BASE}/browse/?${params}`;
}

// O slug da página do show tem a forma "/{titulo}-s{n}/" (ex.: /the-good-doctor-s263/)
// — distingue-se dos torrents de episódios "-s01e02-..." e de packs "-s01-...".
async function resolveShowSlug(imdbId: string, cat?: number): Promise<string | null> {
  const params = new URLSearchParams();
  params.set("imdb_id", imdbId);
  if (cat) params.set("cat", String(cat));
  const html = await open(`${EXTTO_BASE}/browse/?${params}`);
  if (!html) return null;
  const $ = cheerio.load(html);
  let slug: string | null = null;
  $("a[href]").each((_, el) => {
    if (slug) return;
    const href = $(el).attr("href") ?? "";
    if (/^\/[^/]+-s\d+\/?$/.test(href)) slug = href.replace(/\/+$/, "");
  });
  return slug;
}

function isShowPage(url: string): boolean {
  return /\/[^/]+-s\d+\/?\?/.test(url) && !/\/browse\//.test(url);
}

// Parser da página de um show (lista de torrents do episódio/pack pedido).
// A estrutura difere da página de browse: sem "table.search-table", as linhas
// são <tr> com o botão de magnet "search-magnet-btn" (data-id).
export function parseShowResults(html: string): ExtTorrent[] {
  const $ = cheerio.load(html);
  const rows: ExtTorrent[] = [];

  $("tr").each((_, el) => {
    try {
      const $r = $(el);
      if (!$r.find(".search-magnet-btn").length) return;

      const link = $r.find(".float-left a").first();
      const title = link.text().trim();
      if (!title) return;

      const id =
        $r.find(".search-magnet-btn").attr("data-id") ??
        link.attr("href")?.match(/-(\d+)\/?$/)?.[1] ??
        "";
      if (!id) return;
      const path = link.attr("href") ?? undefined;

      const size = sizeTextOf($r);
      const seeds = parseInt(
        ($r.find("span.text-success").first().text().trim() || "0").replace(/,/g, ""),
        10
      );
      const leeches = parseInt(
        ($r.find("span.text-danger").first().text().trim() || "0").replace(/,/g, ""),
        10
      );
      const category = "";

      rows.push({
        id,
        title,
        size,
        sizeBytes: parseSizeBytes(size),
        seeds,
        leeches,
        category,
        path,
      });
    } catch {
      /* skip */
    }
  });

  return rows.sort((a, b) => b.seeds - a.seeds);
}

export function parseResults(html: string): ExtTorrent[] {
  const $ = cheerio.load(html);
  const rows: ExtTorrent[] = [];

  $("tr").each((_, el) => {
    try {
      const $r = $(el);
      if (!$r.find(".search-magnet-btn").length) return;

      let link = $r.find("a.torrent-title-link").first();
      if (!link.length) link = $r.find(".float-left a").first();
      const title = link.text().trim();
      if (!title) return;

      const id =
        $r.find(".search-magnet-btn").attr("data-id") ??
        link.attr("href")?.match(/-(\d+)\/?$/)?.[1] ??
        "";
      if (!id) return;
      const path = link.attr("href") ?? undefined;

      const size = sizeTextOf($r);
      const seeds = parseInt(
        (
          $r.find("td.hide-on-mob .add-block-wrapper span.text-success").first().text().trim() ||
          $r.find("span.text-success").first().text().trim() ||
          "0"
        ).replace(/,/g, ""),
        10
      );
      const leeches = parseInt(
        (
          $r.find("td.hide-on-mob .add-block-wrapper span.text-danger").first().text().trim() ||
          $r.find("span.text-danger").first().text().trim() ||
          "0"
        ).replace(/,/g, ""),
        10
      );
      const category = $r.find(".related-posted a").first().text().trim();

      rows.push({
        id,
        title,
        size,
        sizeBytes: parseSizeBytes(size),
        seeds,
        leeches,
        category,
        path,
      });
    } catch {
      /* skip */
    }
  });

  return rows.sort((a, b) => b.seeds - a.seeds);
}

function parseSizeBytes(size: string): number {
  const m = size.trim().match(/^([\d.,]+)\s*(B|KB|MB|GB|TB)?$/i);
  if (!m) return 0;
  const v = parseFloat(m[1].replace(",", "."));
  const u = (m[2] ?? "B").toUpperCase();
  const mult: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
  return Math.round(v * (mult[u] ?? 1));
}

export function fmtBytes(b: number): string {
  if (b <= 0) return "N/A";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(b) / Math.log(1024));
  return `${(b / 1024 ** i).toFixed(1)} ${u[i]}`;
}
