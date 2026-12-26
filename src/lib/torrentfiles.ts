// Parser bencode minimalista — extrai a lista de ficheiros de um .torrent
// para poder indicar ao Stremio qual ficheiro do pack corresponde ao episódio.

import { createHash } from "crypto";

export interface TorrentFile {
  name: string;
  size: number;
}

// ─── bencode ─────────────────────────────────────────────────────────────────
type BVal = number | Buffer | BVal[] | { [k: string]: BVal };

function bdecode(buf: Buffer): { value: BVal; next: number } | null {
  if (buf.length === 0) return null;
  const c = buf[0];
  if (c === 0x69 /* i */) {
    const end = buf.indexOf(0x65, 1);
    if (end < 0) return null;
    return { value: Number(buf.slice(1, end).toString()), next: end + 1 };
  }
  if (c === 0x6c /* l */) {
    const arr: BVal[] = [];
    let i = 1;
    for (;;) {
      if (i >= buf.length || buf[i] === 0x65) return { value: arr, next: i + 1 };
      const r = bdecode(buf.slice(i));
      if (!r) return null;
      arr.push(r.value);
      i += r.next;
    }
  }
  if (c === 0x64 /* d */) {
    const dict: { [k: string]: BVal } = {};
    let i = 1;
    for (;;) {
      if (i >= buf.length || buf[i] === 0x65) return { value: dict, next: i + 1 };
      const k = bdecode(buf.slice(i));
      if (!k) return null;
      i += k.next;
      const v = bdecode(buf.slice(i));
      if (!v) return null;
      i += v.next;
      dict[(k.value as Buffer).toString("utf-8")] = v.value;
    }
  }
  // string: "<len>:<bytes>"
  const colon = buf.indexOf(0x3a);
  if (colon < 0) return null;
  const len = parseInt(buf.slice(0, colon).toString(), 10);
  if (!Number.isFinite(len) || len < 0) return null;
  const start = colon + 1;
  if (start + len > buf.length) return null;
  return { value: buf.slice(start, start + len), next: start + len };
}

/** Salta um valor bencode e devolve o índice seguinte. */
function bskip(buf: Buffer, i: number): number | null {
  const c = buf[i];
  if (c === undefined) return null;
  if (c === 0x69 /* i */) {
    const e = buf.indexOf(0x65, i + 1);
    return e < 0 ? null : e + 1;
  }
  if (c === 0x6c /* l */ || c === 0x64 /* d */) {
    let j = i + 1;
    for (;;) {
      if (j >= buf.length) return null;
      if (buf[j] === 0x65) return j + 1;
      const n = bskip(buf, j);
      if (n == null) return null;
      j = n;
      if (c === 0x64) {
        const m = bskip(buf, j);
        if (m == null) return null;
        j = m;
      }
    }
  }
  const colon = buf.indexOf(0x3a, i);
  if (colon < 0) return null;
  const len = parseInt(buf.slice(i, colon).toString(), 10);
  if (!Number.isFinite(len) || len < 0) return null;
  return colon + 1 + len;
}

/**
 * infoHash (SHA-1 do dicionário `info`) de um .torrent. Permite construir o
 * magnet sem abrir a página viewtopic.php (que atrás da Cloudflare leva 20 s).
 */
export function infoHashOfTorrent(buf: Buffer): string | null {
  if (buf[0] !== 0x64) return null;
  let i = 1;
  while (i < buf.length && buf[i] !== 0x65) {
    const colon = buf.indexOf(0x3a, i);
    if (colon < 0) return null;
    const klen = parseInt(buf.slice(i, colon).toString(), 10);
    if (!Number.isFinite(klen) || klen < 0) return null;
    const key = buf.slice(colon + 1, colon + 1 + klen).toString();
    const vStart = colon + 1 + klen;
    const vEnd = bskip(buf, vStart);
    if (vEnd == null) return null;
    if (key === "info") {
      return createHash("sha1").update(buf.subarray(vStart, vEnd)).digest("hex");
    }
    i = vEnd;
  }
  return null;
}

// ─── lista de ficheiros ──────────────────────────────────────────────────────
export const VIDEO_RE = /\.(mkv|mp4|avi|m2ts|ts|mov|wmv|flv|webm)$/i;

/**
 * Ficheiros de vídeo de um pack, na ordem original do torrent, com o índice
 * real (`fileIdx`) de cada um. É isto que permite ao Stremio escolher o
 * ficheiro certo de um torrent com 150 ficheiros (ex.: "Anxious Panda - Omegle
 * Games") em vez de ficar sem saber qual reproduzir.
 */
export function listVideoFiles(
  files: TorrentFile[]
): { fileIdx: number; name: string; size: number }[] {
  const out: { fileIdx: number; name: string; size: number }[] = [];
  files.forEach((f, i) => {
    if (VIDEO_RE.test(f.name)) {
      out.push({
        fileIdx: i,
        name: f.name.split("/").pop() ?? f.name,
        size: f.size,
      });
    }
  });
  return out;
}

/**
 * Extrai os ficheiros de um .torrent (Buffer). Devolve null se não for um
 * torrent válido ou for um torrent de ficheiro único (sem lista de ficheiros).
 */
export function parseTorrentFiles(buf: Buffer): TorrentFile[] | null {
  try {
    const root = bdecode(buf);
    if (!root || typeof root.value !== "object" || Array.isArray(root.value)) return null;
    const info = (root.value as { [k: string]: BVal }).info;
    if (!info || typeof info !== "object" || Array.isArray(info)) return null;
    const files = (info as { [k: string]: BVal }).files;
    if (!Array.isArray(files)) return null; // ficheiro único
    const out: TorrentFile[] = [];
    for (const f of files) {
      if (!f || typeof f !== "object" || Array.isArray(f)) continue;
      const fd = f as { [k: string]: BVal };
      const path = Array.isArray(fd.path) ? (fd.path as Buffer[]) : [];
      const name = path.map((p) => (Buffer.isBuffer(p) ? p.toString("utf-8") : "")).join("/");
      const size = typeof fd.length === "number" ? fd.length : 0;
      if (name) out.push({ name, size });
    }
    return out.length ? out : null;
  } catch {
    return null;
  }
}

/**
 * Como parseTorrentFiles, mas também aceita torrents de FICHEIRO ÚNICO
 * (usa info.name / info.length). Devolve null se não for um .torrent válido.
 */
export function parseTorrentFileEntries(buf: Buffer): TorrentFile[] | null {
  try {
    const root = bdecode(buf);
    if (!root || typeof root.value !== "object" || Array.isArray(root.value)) return null;
    const info = (root.value as { [k: string]: BVal }).info;
    if (!info || typeof info !== "object" || Array.isArray(info)) return null;
    const i = info as { [k: string]: BVal };
    if (Array.isArray(i.files)) return parseTorrentFiles(buf);
    if (Buffer.isBuffer(i.name) && typeof i.length === "number")
      return [{ name: i.name.toString("utf-8"), size: i.length }];
    return null;
  } catch {
    return null;
  }
}

/**
 * Escolhe o ficheiro do episódio pedido dentro de uma lista de ficheiros.
 * Regra partilhada por todas as fontes (RuTracker, EXT.to, …):
 *  - 1 único vídeo no torrent → é esse, haja ou não número de episódio;
 *  - vários → identifica pelo número do episódio no nome (`pickEpisodeFileIdx`);
 *  - nada bate certo → null (o cliente é que escolhe).
 */
export function pickEpisode(
  files: TorrentFile[],
  episode: number
): { fileIdx: number; fileName: string } | null {
  const videoFiles = files.filter((f) => VIDEO_RE.test(f.name));
  if (videoFiles.length === 1) {
    const idx = files.indexOf(videoFiles[0]);
    return { fileIdx: idx, fileName: files[idx].name.split("/").pop() ?? files[idx].name };
  }
  const idx = pickEpisodeFileIdx(files, episode);
  if (idx === null) return null;
  return { fileIdx: idx, fileName: files[idx].name.split("/").pop() ?? files[idx].name };
}

// ─── Temporada / episódio a partir do nome do ficheiro ──────────────────────
//
// Os packs no RuTracker usam nomes muito variados:
//   "Breaking.Bad.S01.E01.BDRip.1080p-SOFCJ.mkv"
//   "Season 1/S1E01 - Pilot.mp4"
//   "Season 1/s01e01.avi"
//   "Show - 05.mkv"
// Estes padrões extraem (temporada, episódio) sem falsos positivos em
// marcadores técnicos ("1080p", "x264", "5.1", "DTS-HD").

const SEASON_RES: RegExp[] = [
  // "Season 1", "Season.1", "Сезон 1"
  /(?:^|[^a-z0-9])(?:season|сезон|sezon|temporada|staffel)[\s._-]*(\d{1,2})(?![0-9])/i,
  // "S01E02", "S1.E02", "s01 - ..." (a letra tem de estar sozinha)
  /(?:^|[^a-z0-9])s(\d{1,2})(?=[\s._-]*e\d{1,3}(?![0-9])|[\s._-]|$)/i,
  // "1x02", "01x02" (formato alternativo muito usado em packs)
  /(?:^|[^a-z0-9])(\d{1,2})x\d{1,3}(?![0-9])/i,
];

/** Número da temporada indicado no nome/caminho do ficheiro (undefined se não houver). */
export function parseSeasonOf(name: string): number | undefined {
  for (const re of SEASON_RES) {
    const m = name.match(re);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (Number.isFinite(n) && n >= 0 && n <= 99) return n;
  }
  return undefined;
}

const EPISODE_RES: RegExp[] = [
  // "S01E02" (o número da temporada vem antes, por isso capturamos o "E")
  /(?:^|[^a-z0-9])s\d{1,2}e(\d{1,3})(?![0-9])/i,
  // "1x02", "01x02" (formato alternativo)
  /(?:^|[^a-z0-9])\d{1,2}x(\d{1,3})(?![0-9])/i,
  // "E02", "EP02", "Episode 2"
  /(?:^|[^a-z0-9])e(?:p|pisode|isod)?[\s._-]*(\d{1,3})(?![0-9])/i,
];

/**
 * Número do episódio indicado no nome do ficheiro (undefined se não houver).
 * O 3.º padrão ("Show - 05.mkv") só é usado como último recurso e exige que o
 * número esteja imediatamente antes da extensão — assim "5.1" de "DTS-HD.MA.5.1"
 * nunca é lido como episódio 5.
 */
export function parseEpisodeOf(name: string): number | undefined {
  const clean = name.replace(/\[{1,2}[^\[\]]*/g, " ");
  for (const re of EPISODE_RES) {
    const m = clean.match(re);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (Number.isFinite(n) && n >= 0 && n <= 99) return n;
  }
  const tail = clean.match(/(?:^|[\s._-])(\d{1,3})(?=[._\s-][a-z0-9]{2,4}$)/i);
  if (tail) {
    const n = parseInt(tail[1], 10);
    if (Number.isFinite(n) && n >= 0 && n <= 99) return n;
  }
  return undefined;
}

export interface EpisodeFile {
  /** Índice real do ficheiro no torrent (o `fileIdx` que o Stremio espera). */
  fileIdx: number;
  /** Nome do ficheiro (sem o caminho). */
  name: string;
  size: number;
  season?: number;
  episode?: number;
}

/**
 * Lista os vídeos de um pack como episódios.
 * Quando os nomes não trazem números (raro), os episódios são numerados pela
 * ordem dos ficheiros, para que o Stremio possa pelo menos listar e abrir o
 * pack completo.
 */
export function listEpisodes(files: TorrentFile[]): EpisodeFile[] {
  const out: EpisodeFile[] = [];
  let auto = 0;
  files.forEach((f, i) => {
    if (!VIDEO_RE.test(f.name)) return;
    if (/sample|proof|trailer/i.test(f.name)) return;
    const season = parseSeasonOf(f.name);
    const episode = parseEpisodeOf(f.name);
    out.push({
      fileIdx: i,
      name: f.name.split("/").pop() ?? f.name,
      size: f.size,
      ...(season !== undefined ? { season } : {}),
      ...(episode !== undefined ? { episode } : {}),
    });
    auto += 1;
  });
  // Sem números nos nomes: numerar pela ordem.
  if (out.length && out.every((e) => e.episode === undefined)) {
    return out.map((e, idx) => ({ ...e, episode: idx + 1 }));
  }
  return out;
}

/**
 * Escolhe o ficheiro do episódio pedido dentro de um pack.
 * Regras:
 *  - se o pack só tem UM vídeo → é esse (haja ou não número de episódio);
 *  - se a temporada pedida existir → procura o episódio DENTRANCA dela;
 *  - fallback: procura o episódio em qualquer temporada (packs "S1-S5");
 *  - nada bate certo → null (o Stremio escolhe por conta).
 */
export function selectEpisode(
  files: TorrentFile[],
  season?: number,
  episode?: number
): EpisodeFile | null {
  const videos = listEpisodes(files);
  if (!videos.length) return null;
  if (videos.length === 1) {
    const only = videos[0];
    // vídeo único de OUTRA temporada (ex.: torrent do S05E01 num pedido S01)
    if (season !== undefined && only.season !== undefined && only.season !== season)
      return null;
    return only;
  }
  if (episode === undefined) return null;

  if (season !== undefined) {
    const inSeason = videos.filter((v) => v.season === season);
    if (inSeason.length) {
      return inSeason.find((v) => v.episode === episode) ?? null;
    }
    // Nenhum ficheiro tem a temporada pedida. Fallback por episódio só quando
    // os nomes NÃO indicam temporada nenhuma (ex.: "01.mkv", "05.avi"); se o
    // pack é claramente de outra temporada (S05), devolver o E02 dele daria
    // S05E02 num pedido S01E02 — nesse caso null (fica "não identificado").
    if (videos.some((v) => v.season !== undefined)) return null;
  }
  return videos.find((v) => v.episode === episode) ?? null;
}

/**
 * Índice (fileIdx) do ficheiro de vídeo do episódio pedido dentro do pack.
 * Procura o número do episódio como token isolado no nome (ex.: " - 01 ",
 * "[01]", "e01", "01.mkv" — mas não "10" quando se pede o 1).
 * Fallback: se nada bater certo, devolve null (o Stremio escolhe por conta).
 */
export function pickEpisodeFileIdx(
  files: TorrentFile[],
  episode: number
): number | null {
  const videoIdx: number[] = [];
  files.forEach((f, i) => {
    // ignora samples/trailers
    if (!/sample|proof|trailer/i.test(f.name) && VIDEO_RE.test(f.name))
      videoIdx.push(i);
  });
  if (!videoIdx.length) return null;

  const padded = String(episode).padStart(2, "0");
  // padrões por prioridade: "E02"/"EP02"/"S05E02"/" - 02 "/"[02]"/"02."
  // ATENÇÃO: antes do "E" vem o dígito da temporada ("S05E08"), pelo que o
  // lookbehind só pode excluir LETRAS (evitar "…ve08"), nunca dígitos.
  const patterns = [
    new RegExp(`(?<![a-z])e+p?${padded}(?![0-9])`, "i"),
    new RegExp(`(?:^|[[\\s._/-])${padded}(?![0-9])`),
    new RegExp(`(?<![a-z])e+p?${episode}(?![0-9])`, "i"),
    new RegExp(`(?:^|[[\\s._/-])0*${episode}(?![0-9])`),
  ];

  // Variação "limpa" do nome: remove o conteúdo técnico de [ … ] (ex.:
  // "[BDRip 1080p HEVC 10bits FLAC]") para o "10" de "10bits" nunca fazer
  // match com o episódio 10. O nome original fica como 2.ª passada para
  // lançamentos onde o número do episódio está DENTRO de parênteses retos
  // (ex.: "[05] Tokyo Revengers.mkv").
  const clean = (s: string) => s.replace(/\[{1,2}[^\[\]]*/g, " ");

  for (const re of patterns) {
    for (const i of videoIdx) {
      if (re.test(clean(files[i].name))) return i;
    }
  }
  for (const re of patterns) {
    for (const i of videoIdx) {
      if (re.test(files[i].name)) return i;
    }
  }
  return null;
}
