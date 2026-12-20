import groupsJson from "./groups.json";

/** Qualidade de um fórum do RuTracker (derivada do nome do fórum). */
export type ForumQuality = "uhd" | "hd" | "dvd" | "sd";

export interface ForumGroup {
  /** IDs dos fóruns-FOLHA (os pais não filtram descendentes no `f[]`). */
  ids: string[];
  /** Mapa fórum → qualidade. */
  quality: Record<string, ForumQuality>;
}

const raw = groupsJson as unknown as Record<string, ForumGroup>;

export const MOVIE_FORUMS: ForumGroup = {
  ids: raw.movie?.ids ?? [],
  quality: raw.movie?.quality ?? {},
};

export const SERIES_FORUMS: ForumGroup = {
  ids: raw.series?.ids ?? [],
  quality: raw.series?.quality ?? {},
};

export function forumsFor(kind: "movie" | "series"): ForumGroup {
  return kind === "series" ? SERIES_FORUMS : MOVIE_FORUMS;
}

/** Qualidade de um fórum (desconhecido → "sd"). */
export function forumQuality(forumId: string | undefined, kind: "movie" | "series"): ForumQuality {
  if (!forumId) return "sd";
  return forumsFor(kind).quality[forumId] ?? "sd";
}

/** Fóruns que exigem marca de alta definição no título ("1080"/"4K"). */
export function isHDForum(forumId: string | undefined, kind: "movie" | "series"): boolean {
  const q = forumQuality(forumId, kind);
  return q === "hd" || q === "uhd";
}

/**
 * Ordem de preferência da qualidade (UHD > HD > DVD > SD).
 * Usada para ordenar os resultados quando o resto do ranking empata.
 */
export const QUALITY_ORDER: Record<ForumQuality, number> = {
  uhd: 3,
  hd: 2,
  dvd: 1,
  sd: 0,
};
