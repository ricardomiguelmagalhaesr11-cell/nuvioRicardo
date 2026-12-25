// Motor de diagnóstico: reproduz, offline, as decisões do stream route
// (rankTitle + is1080 + fileIdx) para se poder ver exatamente porque é que um
// torrent aparece ou desaparece da lista devolvida ao Nuvio.
//
// Serve também para comparar o comportamento ANTIGO (antes da correção) com o
// atual, que é o que explica o caso reportado:
//   "Dexter: Resurrection S02E09" → o EXT.to tem 3 packs, mas dois deles
//   ("…HD1080p…") eram rejeitados pelo filtro de 1080p e um excerpt parcial do
//   btdig apontava para o ficheiro errado ("readme.mkv", "#8" em vez de "#0").

import { rankTitle } from "./imdb";
import { is1080 } from "./quality";
import { selectEpisode, parseEpisodeOf, parseSeasonOf, VIDEO_RE } from "./torrentfiles";

export interface DiagnosisCandidateInput {
  source?: string;
  title: string;
  seeds?: number;
  size?: string;
  /** Nomes dos ficheiros (excerpt parcial do btdig ou listagem completa). */
  files?: string[];
  /** Total de ficheiros do torrent, quando conhecido. */
  filesTotal?: number;
}

export interface DiagnosisInput {
  query: string;
  season?: number;
  episode?: number;
  candidates: DiagnosisCandidateInput[];
}

export interface DiagnosisVerdict {
  position: number;
  source: string;
  title: string;
  seeds: number;
  size: string;
  rank: number;
  rankLabel: string;
  is1080: boolean;
  is1080Legacy: boolean;
  fileIdx?: number;
  fileIdxTrusted: boolean;
  fileName?: string;
  legacyFileIdx?: number;
  legacyFileName?: string;
  verdict: "aceite" | "rejeitado";
  reason: string;
  legacyVerdict: "aceite" | "rejeitado";
  fixedByPatch: boolean;
}

// ─── regra ANTIGA de 1080p (antes da correção) ───────────────────────────────
const LEGACY_FULLHD =
  /(?:^|[^a-z0-9])(?:1080[ ._-]*[pр](?:24|25|30|50|60)?|full[ ._-]*hd|fhd|1920\s*[x×х*]\s*1080p?)(?![a-z0-9])/i;
const LEGACY_OTHER =
  /(?:^|[^a-z0-9])(?:(?:360|480|540|576|720|900|1440|2160|4320)[pi]?|1080[ ._-]*i|[248]k|uhd|ultra[ ._-]*hd|\d{3,4}\s*[x×х*]\s*(?:360|480|540|576|720|900|1440|2160|4320)[pi]?)(?![a-z0-9])/i;
export function is1080Legacy(title: string, file = ""): boolean {
  const label = `${title} ${file}`;
  return LEGACY_FULLHD.test(label) && !LEGACY_OTHER.test(label);
}

// ─── escolha ANTIGA do ficheiro (sem filtro de lixo nem guarda de partial) ────
type LegacyFile = { fileIdx: number; name: string; season?: number; episode?: number };
function legacyVideos(files: { name: string }[]): LegacyFile[] {
  const out: LegacyFile[] = [];
  files.forEach((f, i) => {
    if (!VIDEO_RE.test(f.name)) return;
    if (/sample|proof|trailer/i.test(f.name)) return;
    const season = parseSeasonOf(f.name);
    const episode = parseEpisodeOf(f.name);
    out.push({ fileIdx: i, name: f.name.split("/").pop() ?? f.name, season, episode });
  });
  if (out.length && out.every((e) => e.episode === undefined)) {
    return out.map((e, idx) => ({ ...e, episode: idx + 1 }));
  }
  return out;
}
function legacySelect(
  files: { name: string }[],
  season?: number,
  episode?: number
): LegacyFile | null {
  const videos = legacyVideos(files);
  if (!videos.length) return null;
  if (videos.length === 1) {
    const only = videos[0];
    if (season !== undefined && only.season !== undefined && only.season !== season)
      return null;
    return only;
  }
  if (episode === undefined) return null;
  if (season !== undefined) {
    const inSeason = videos.filter((v) => v.season === season);
    if (inSeason.length) return inSeason.find((v) => v.episode === episode) ?? null;
    if (videos.some((v) => v.season !== undefined)) return null;
  }
  return videos.find((v) => v.episode === episode) ?? null;
}

function rankLabel(rank: number): string {
  if (rank === Infinity) return "∞";
  return Number.isInteger(rank) ? String(rank) : rank.toFixed(1);
}

function rankReason(rank: number, season?: number, episode?: number): string {
  if (rank === 0) return "episódio exato";
  if (rank === 0.5) return "intervalo que cobre o episódio pedido";
  if (rank === 50) return `pack da temporada ${season}`;
  if (rank === 60) return "intervalo de temporadas";
  if (rank === 100) return "série completa";
  if (rank === Infinity)
    return episode !== undefined
      ? `não corresponde a S${season ?? "?"}E${episode} (outra temporada/episódio)`
      : "título não reconhecido";
  return "correspondência parcial";
}

/** Avalia um candidato exatamente como o stream route o faz hoje. */
export function evaluateCandidate(
  input: DiagnosisCandidateInput,
  season: number | undefined,
  episode: number | undefined,
  position = 0
): DiagnosisVerdict {
  const title = input.title.trim();
  const files = (input.files ?? []).map((name) => ({ name, size: 0 }));
  const rank = season !== undefined ? rankTitle(title, season, episode) : 0;
  const qualityOk = is1080(title);
  const qualityOkLegacy = is1080Legacy(title);

  let fileIdx: number | undefined;
  let fileName: string | undefined;
  let fileIdxTrusted = false;
  let fileNote = "";

  if (episode !== undefined && files.length) {
    const complete =
      input.filesTotal === undefined || input.filesTotal <= files.length;
    // Não atribuir fileIdx a excerpts parciais: a posição só é fiável
    // quando recebemos a listagem completa do torrent.
    const hit = complete ? selectEpisode(files, season, episode) : null;
    if (hit) {
      fileIdx = hit.fileIdx;
      fileName = hit.name;
      fileIdxTrusted = complete;
    } else if (!complete) {
      fileNote = `excerpt parcial (${files.length}/${input.filesTotal}): sem fileIdx — fica para a revalidação por infoHash`;
    } else {
      fileNote = "pack sem episódio identificado nos nomes";
    }
  }

  const legacyHit =
    episode !== undefined && files.length
      ? legacySelect(files, season, episode)
      : null;

  let verdict: "aceite" | "rejeitado" = "aceite";
  let reason = "";
  if (!Number.isFinite(rank)) {
    verdict = "rejeitado";
    reason = `rank=${rankLabel(rank)} — ${rankReason(rank, season, episode)}`;
  } else if (!qualityOk) {
    verdict = "rejeitado";
    reason = "não é 1080p (filtro de qualidade)";
  } else {
    reason = `rank=${rankLabel(rank)} (${rankReason(rank, season, episode)})`;
    if (fileNote) reason += ` · ${fileNote}`;
    else if (fileName)
      reason += ` · ficheiro #${fileIdx} ${fileName}${fileIdxTrusted ? "" : " (índice não confirmado)"}`;
  }

  const legacyVerdict: "aceite" | "rejeitado" =
    Number.isFinite(rank) && qualityOkLegacy ? "aceite" : "rejeitado";

  // "corrigido pelo patch": o resultado mudou por causa das correções
  // (filtro de 1080p com HD1080p/FHD1080p, excerpts parciais e ficheiros de aviso).
  const legacyJunk =
    legacyHit !== null &&
    (fileIdx === undefined || legacyHit.fileIdx !== fileIdx) &&
    (!fileIdxTrusted && legacyHit.fileIdx !== undefined);
  const fixedByPatch =
    verdict !== legacyVerdict ||
    (legacyHit !== null && legacyHit.fileIdx !== fileIdx && legacyHit.fileIdx !== undefined) ||
    (!qualityOkLegacy && verdict === "aceite") ||
    legacyJunk;

  return {
    position,
    source: input.source ?? "manual",
    title,
    seeds: input.seeds ?? 0,
    size: input.size ?? "—",
    rank,
    rankLabel: rankLabel(rank),
    is1080: qualityOk,
    is1080Legacy: qualityOkLegacy,
    ...(fileIdx !== undefined ? { fileIdx } : {}),
    fileIdxTrusted,
    ...(fileName ? { fileName } : {}),
    ...(legacyHit ? { legacyFileIdx: legacyHit.fileIdx, legacyFileName: legacyHit.name } : {}),
    verdict,
    reason,
    legacyVerdict,
    fixedByPatch,
  };
}

export function evaluateRun(input: DiagnosisInput): DiagnosisVerdict[] {
  return input.candidates.map((c, i) =>
    evaluateCandidate(c, input.season, input.episode, i)
  );
}

/** Ordenação final do stream route (seeds → verificado → rank). */
export function sortAccepted(list: DiagnosisVerdict[]): DiagnosisVerdict[] {
  return [...list]
    .filter((v) => v.verdict === "aceite")
    .sort((a, b) => {
      if (b.seeds !== a.seeds) return b.seeds - a.seeds;
      const va = a.fileIdx !== undefined && a.fileIdxTrusted ? 0 : 1;
      const vb = b.fileIdx !== undefined && b.fileIdxTrusted ? 0 : 1;
      if (va !== vb) return va - vb;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.title.localeCompare(b.title);
    });
}
