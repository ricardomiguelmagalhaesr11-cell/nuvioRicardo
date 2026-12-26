// ─── Metadados públicos de um torrent (por infoHash) ─────────────────────────
//
// Porquê: o BTDig devolve torrents da DHT com magnets directos, mas só mostra
// uma AMOSTRA dos ficheiros ("excerpt"). Sem a lista completa não é possível
// dizer qual é o `fileIdx` do episódio — e é isso que faltava nos resultados
// (o "✅ ficheiro" do Nuvio/Stremio, que só aparece quando o índice é
// conhecido). O RuTracker já tinha um caminho por infoHash, mas obrigava a
// sessão e demorava; aqui usa-se a cache pública de .torrent (itorrents), que
// devolve o ficheiro verdadeiro em ~1 s e sem login.
//
// Tudo com prazos curtos e cache (memória + PostgreSQL), porque isto corre no
// meio do prazo da resposta do stream.

import {
  parseTorrentFileEntries,
  selectEpisode,
  type TorrentFile,
} from "./torrentfiles";
import { loadFileIndexByHash, saveFileIndex } from "./fileindex-store";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

/**
 * Fontes do .torrent por infoHash. `itorrents.net` é o destino do redirect de
 * `itorrents.org`; pedir directamente o .net poupa um salto (e ~0.5 s).
 */
const TORRENT_SOURCES = [
  (h: string) => `https://itorrents.net/torrent/${h}.torrent`,
  (h: string) => `https://itorrents.org/torrent/${h}.torrent`,
  (h: string) => `https://itorrents.net/torrent/${h.toUpperCase()}.torrent`,
];

const NEGATIVE_TTL = 3 * 60 * 1000;
const POSITIVE_TTL = 12 * 60 * 60 * 1000;

type Entry = { files: TorrentFile[] | null; at: number };

const g = globalThis as typeof globalThis & {
  __torrentMetaCache?: Map<string, Entry>;
  __torrentMetaInflight?: Map<string, Promise<TorrentFile[] | null>>;
  __seedScrapeCache?: Map<string, { seeds: number; at: number }>;
};
const cache = (g.__torrentMetaCache ??= new Map<string, Entry>());
const inflight = (g.__torrentMetaInflight ??= new Map<
  string,
  Promise<TorrentFile[] | null>
>());

function remember(hash: string, files: TorrentFile[] | null) {
  if (cache.size > 800) cache.clear();
  cache.set(hash, { files, at: Date.now() });
}

/**
 * Lista de ficheiros de um torrent a partir do infoHash.
 * Devolve null se nenhuma fonte responder (o stream fica sem `fileIdx`, como
 * antes — nunca inventa um índice).
 */
export async function fetchTorrentFiles(
  infoHash: string,
  ms = 2600,
): Promise<TorrentFile[] | null> {
  const hash = infoHash.toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(hash)) return null;

  const hit = cache.get(hash);
  if (hit) {
    const ttl = hit.files ? POSITIVE_TTL : NEGATIVE_TTL;
    if (Date.now() - hit.at < ttl) return hit.files;
  }

  // Cache persistente (PostgreSQL) — só guarda listagens completas.
  const stored = await loadFileIndexByHash(hash).catch(() => null);
  if (stored && stored.length) {
    remember(hash, stored);
    return stored;
  }

  const running = inflight.get(hash);
  if (running) return running;

  const task = (async () => {
    const tries = await Promise.all(
      TORRENT_SOURCES.map(async (src) => {
        try {
          const res = await fetch(src(hash), {
            headers: {
              "User-Agent": UA,
              Accept: "application/x-bittorrent,application/octet-stream,*/*",
            },
            redirect: "follow",
            signal: AbortSignal.timeout(ms),
          });
          if (!res.ok) return null;
          const buf = Buffer.from(await res.arrayBuffer());
          return parseTorrentFileEntries(buf);
        } catch {
          return null;
        }
      }),
    );
    const files = tries.find((f) => f && f.length) ?? null;
    remember(hash, files);
    if (files) {
      await saveFileIndex("hash", hash, files, { infoHash: hash }).catch(
        () => {},
      );
    }
    if (!files)
      console.log(
        `[meta] ${hash.slice(0, 8)} — nenhuma cache pública devolveu o .torrent`,
      );
    return files;
  })();

  inflight.set(hash, task);
  try {
    return await task;
  } finally {
    inflight.delete(hash);
  }
}

/** Índice + nome do ficheiro do episódio pedido, a partir do infoHash. */
export async function resolveEpisodeFileByHash(
  infoHash: string,
  season?: number,
  episode?: number,
  ms = 2600,
): Promise<{ fileIdx: number; fileName: string; filesTotal: number } | null> {
  if (episode === undefined) return null;
  const files = await fetchTorrentFiles(infoHash, ms);
  if (!files) return null;
  const hit = selectEpisode(files, season, episode);
  if (!hit) {
    console.log(
      `[meta] ${infoHash.slice(0, 8)} S${season ?? "?"}E${episode} — lista obtida (${files.length}) mas nenhum ficheiro casa: ${files
        .slice(0, 5)
        .map((f) => f.name.split("/").pop())
        .join(" | ")}`,
    );
    return null;
  }
  return { fileIdx: hit.fileIdx, fileName: hit.name, filesTotal: files.length };
}

// ─── Seeds de torrents DHT (scrape HTTP) ─────────────────────────────────────
//
// O btdig não reporta seeds; o Nuvio mostrava "0 seeds" e (em muitos casos)
// descarta esses streams por os considerar mortos. Os trackers HTTP públicos
// respondem a um scrape com o nº real de seeders/leechers — basta o infoHash.

const SCRAPE_TRACKERS = [
  "http://tracker.opentrackr.org:1337/scrape?info_hash=",
  "http://tracker.dler.org:6969/scrape?info_hash=",
  "http://tracker.torrent.eu.org:451/scrape?info_hash=",
  "https://open.tracker.cl/scrape?info_hash=",
];

const seedCache = (g.__seedScrapeCache ??= new Map<
  string,
  { seeds: number; at: number }
>());

/** Percent-encoding dos 20 bytes do infoHash (formato exigido pelo scrape). */
function encodeHash(hash: string): string {
  return [...Buffer.from(hash, "hex")]
    .map((b) => `%${b.toString(16).padStart(2, "0")}`)
    .join("");
}

/**
 * Nº de seeders de um infoHash via scrape HTTP dos trackers públicos.
 * Devolve null se nenhum tracker responder (→ o chamador mantém 0/desconhecido).
 */
export async function scrapeSeeds(
  infoHash: string,
  ms = 2200,
): Promise<number | null> {
  const hash = infoHash.toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(hash)) return null;

  const hit = seedCache.get(hash);
  if (hit && Date.now() - hit.at < 3 * 60 * 1000) return hit.seeds;

  const encoded = encodeHash(hash);
  const values = await Promise.all(
    SCRAPE_TRACKERS.map(async (base) => {
      try {
        const res = await fetch(base + encoded, {
          headers: { "User-Agent": UA },
          signal: AbortSignal.timeout(ms),
        });
        if (!res.ok) return null;
        const text = Buffer.from(await res.arrayBuffer()).toString("latin1");
        // d5:filesd20:<hash>d8:completei<seeders>e10:downloadedi…e10:incomplete…
        const m = text.match(/8:completei(\d+)e/);
        return m ? parseInt(m[1], 10) : null;
      } catch {
        return null;
      }
    }),
  );
  const known = values.filter((v): v is number => v !== null);
  if (!known.length) return null;
  const seeds = Math.max(...known);
  if (seedCache.size > 800) seedCache.clear();
  seedCache.set(hash, { seeds, at: Date.now() });
  return seeds;
}

/**
 * Completa os seeds de uma lista de torrents (em paralelo, com prazo).
 * Devolve um mapa infoHash → seeders; hashes sem resposta ficam de fora.
 */
export async function scrapeSeedsMany(
  hashes: string[],
  ms = 2200,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const unique = [...new Set(hashes.map((h) => h.toLowerCase()))].filter((h) =>
    /^[0-9a-f]{40}$/.test(h),
  );
  if (!unique.length) return out;
  await Promise.race([
    Promise.all(
      unique.map(async (h) => {
        const s = await scrapeSeeds(h, ms);
        if (s !== null && s > 0) out.set(h, s);
      }),
    ),
    new Promise((r) => setTimeout(r, ms + 200)),
  ]);
  return out;
}
