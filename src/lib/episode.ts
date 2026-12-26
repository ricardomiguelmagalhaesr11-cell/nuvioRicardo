/**
 * Identificação de um episódio pelo NOME (não pelo número).
 *
 * Porquê: as séries novas (ex.: "Harry Potter" 2026, HBO) são lançadas com o
 * nome do episódio no título do ficheiro E SEM marcação SxxEyy — ou com o
 * subtítulo da temporada pelo meio:
 *
 *   Harry.Potter.and.the.Philosophers.Stone.S01E01.The.Boy.Who.Lived.1080p…
 *   Harry.Potter.Finding.Harry.The.Craft.Behind.the.Magic.1080p…   (Especial)
 *
 * O `rankTitle()` só reconhece SxxEyy / "сезон N" / "N из M", por isso estes
 * lançamentos ficavam com rank=Infinity e eram rejeitados (ou, nos Especiais —
 * temporada 0 —, nunca casavam, porque "S00E01" não existe em nenhum release).
 *
 * Este módulo é PURO (sem imports) para poder ser testado directamente com
 * `node tests/…mjs` (o Node 22 corre .ts sem bundler).
 */

const STOP = new Set([
  "the",
  "and",
  "with",
  "from",
  "that",
  "this",
  "your",
  "their",
  "into",
  "over",
  "after",
  "before",
  "about",
  "there",
  "here",
  "what",
  "when",
  "where",
  "which",
  "who",
  "will",
  "have",
  "been",
  "were",
  "then",
  "than",
  "them",
  "they",
  "part",
  "episode",
  "temporada",
  "season",
]);

/** Normaliza (minúsculas, sem acentos, só [a-z0-9] separados por espaço). */
export function normalizeName(s: string | undefined | null): string {
  return (s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Nomes de episódio que NÃO identificam nada ("TBA", "Episode 3", "Pilot"…). */
export function isTrivialEpisodeName(name: string | undefined | null): boolean {
  const n = normalizeName(name);
  if (!n) return true;
  if (/^(tba|tbd|unknown|n a|na|none|special|especial|pilot|finale)$/.test(n))
    return true;
  // "Episode 3", "Ep 2", "Part 1" — o número já vem no SxxEyy
  if (/^(episode|ep|part|chapter)\s*\d+$/.test(n)) return true;
  return false;
}

/**
 * Tokens significativos do nome do episódio (≥ 4 letras, sem stopwords).
 * "The Boy Who Lived" → ["boy", "lived"]; "The Sorting Hat" → ["sorting"].
 */
export function episodeNameTokens(name: string | undefined | null): string[] {
  if (isTrivialEpisodeName(name)) return [];
  const n = normalizeName(name);
  return Array.from(
    new Set(
      n
        .split(/\s+/)
        .filter((t) => t.length >= 4 && !/^\d+$/.test(t) && !STOP.has(t)),
    ),
  );
}

/** (temporada, episódio) declarados explicitamente no título. */
function markersOf(title: string): { s: number; e: number }[] {
  const t = normalizeName(title).toUpperCase();
  const out: { s: number; e: number }[] = [];
  for (const m of t.matchAll(/(?<![0-9])S0*(\d{1,2})\s?E0*(\d{1,3})(?![0-9])/g))
    out.push({ s: parseInt(m[1], 10), e: parseInt(m[2], 10) });
  for (const m of t.matchAll(/(?<![0-9A-Z])(\d{1,2})X0*(\d{1,3})(?![0-9])/g))
    out.push({ s: parseInt(m[1], 10), e: parseInt(m[2], 10) });
  return out;
}

/**
 * Rank de um torrent face ao NOME do episódio pedido.
 *
 * Regras (conservadoras — nunca contradizem o `rankTitle`):
 *  - se o título declara SxxEyy: só aceita se for EXACTAMENTE o episódio pedido
 *    (rank 0); qualquer outra marcação → Infinity (é outro episódio, mesmo que
 *    o nome do episódio apareça: "S01E01 … The Sorting Hat" não é o E01);
 *  - se o título NÃO declara SxxEyy: aceita quando TODOS os tokens
 *    significativos do nome do episódio aparecem no título
 *    (season 0/Especiais → 0.25; temporadas normais → 1.5, atrás dos SxxEyy);
 *  - nome trivial ("TBA", "Episode 1") ou sem tokens → Infinity (não decide).
 */
export function rankByEpisodeName(
  title: string,
  episodeName: string | undefined | null,
  season?: number,
  episode?: number,
): number {
  const tokens = episodeNameTokens(episodeName);
  if (!tokens.length) return Infinity;

  const marks = markersOf(title);
  if (marks.length) {
    const exact =
      season !== undefined &&
      episode !== undefined &&
      marks.some((m) => m.s === season && m.e === episode);
    return exact ? 0 : Infinity;
  }

  const hay = new Set(normalizeName(title).split(/\s+/).filter(Boolean));
  if (!hay.size) return Infinity;
  const present = tokens.filter((t) => hay.has(t));
  if (present.length !== tokens.length) return Infinity;

  // Sem marcação SxxEyy: nos Especiais (temporada 0) é a única forma de casar,
  // por isso fica à frente; nas outras temporadas é um extra (atrás do SxxEyy).
  if (season === 0) return 0.25;
  return 1.5;
}

/**
 * Queries de pesquisa dedicadas ao NOME do episódio (RuTracker/btdig).
 * Devolve [] quando o nome é trivial.
 */
export function episodeNameQueries(
  showTitles: (string | undefined | null)[],
  episodeName: string | undefined | null,
): string[] {
  if (!episodeNameTokens(episodeName).length) return [];
  const name = (episodeName ?? "").trim().replace(/\s+/g, " ");
  const out: string[] = [];
  const push = (q: string) => {
    const v = q.trim();
    if (v.length >= 4 && !out.includes(v)) out.push(v);
  };
  push(name);
  for (const t of showTitles) {
    const base = (t ?? "").trim();
    if (base.length >= 2) push(`${base} ${name}`);
  }
  return out;
}
