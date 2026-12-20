/**
 * Utilitários de título: normalização, variantes de pesquisa e verificação
 * de relevância dos títulos dos torrents face ao título pedido.
 *
 * Porquê: o RuTracker indexa os lançamentos por nomes muito variados
 * ("Breaking Bad", "Breaking-Bad", "Breaking.Bad.S01E01", "Breaking Bad S01").
 * A pesquisa por espaço funciona, mas a variante com HÍFENS é a que devolve
 * mais resultados relevantes (o tracker trata "-" como separador de palavras).
 */

/** Normaliza um título: minúsculas, sem acentos, só letras/números/espaços. */
export function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Tokens significativos (ignora números isolados e palavras de 1 letra). */
export function titleTokens(s: string): string[] {
  return normalizeTitle(s)
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t));
}

/**
 * Remove marcadores de temporada/episódio do título base
 * ("Arcane S01E02" → "Arcane", "The Last of Us Season 2" → "The Last of Us").
 */
export function stripEpisodeMarkers(s: string): string {
  return s
    .replace(/\bS\d{1,2}E\d{1,2}(?:-\d{1,2})?\b/gi, " ")
    .replace(/\bS\d{1,2}\b(?!\s*\d)/gi, " ")
    .replace(/\b\d{1,2}x\d{1,2}\b/gi, " ")
    .replace(/\bSEASONS?\s*\d{1,2}\b/gi, " ")
    .replace(/\b(?:SEASON|TEMPORADA|СЕЗОН)\s*\d{1,2}\b/gi, " ")
    .replace(/\b(?:TEMPORADA|СЕЗОН)\s*\d{1,2}\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Gera as variantes de pesquisa de um título:
 *  - a forma normalizada (espaços);
 *  - a forma com HÍFENS ("The-Last-of-Us") — melhor relevância no RuTracker;
 *  - a forma sem marcadores de temporada/episódio.
 */
export function titleVariants(title: string): string[] {
  const out = new Set<string>();
  const base = title.trim();
  if (!base) return [];
  out.add(base);

  const stripped = stripEpisodeMarkers(base);
  if (stripped) out.add(stripped);

  for (const v of [base, stripped]) {
    if (!v) continue;
    // Hífenização: "The Last of Us" → "The-Last-of-Us"
    const hyphen = v.replace(/\s+/g, "-");
    if (hyphen && !out.has(hyphen)) out.add(hyphen);
    // Pontuação (scene): "The.Last.of.Us"
    const dotted = v.replace(/\s+/g, ".");
    if (dotted && !out.has(dotted)) out.add(dotted);
  }

  return [...out].filter(Boolean);
}

/**
 * Verifica se o título de um torrent é relevante para o(s) título(s) pedido(s).
 *
 * Regras:
 *  - todos os tokens do pedido têm de aparecer no torrent (títulos
 *    curtos: ≤ 2 tokens → todos obrigatórios);
 *  - títulos longos aceitam ≥ 80% dos tokens, mas o token mais longo
 *    (o mais distintivo) é sempre obrigatório;
 *  - o torrent não pode indicar OUTRO título completamente diferente.
 */
export function isRelevantTitle(
  torrentTitle: string,
  targetTitles: (string | undefined)[],
): boolean {
  // Um título isolado como Dark não deve casar com Dark Machine ou Dark Elf.
  const names = targetTitles
    .filter((s): s is string => !!s)
    .map(normalizeTitle)
    .filter(Boolean);
  if (!names.length) return false;
  if (names.length > 1)
    return [...new Set(names)].some((n) => isRelevantTitle(torrentTitle, [n]));
  if (!names[0].includes(" ")) {
    return torrentTitle.split(/\s+[|/]\s+/).some((part) => {
      const clean = normalizeTitle(part.replace(/^(?:\s*\[[^\]]+\]\s*)+/, ""));
      return names.some(
        (n) =>
          clean === n ||
          (clean.startsWith(n + " ") &&
            /^(?:\d|s\d|e\d|season|complete|полн|сезон|web|bdrip|bluray|blu ray|dvd|hdr|uhd|multi|netflix|nf |remux|extended|uncut|bd\b)/u.test(
              clean.slice(n.length + 1),
            )),
      );
    });
  }
  const targets = targetTitles
    .map((t) => (t ?? "").trim())
    .filter((t) => t.length > 0)
    .map((t) => ({ raw: t, tokens: titleTokens(t) }))
    .filter((t) => t.tokens.length > 0);

  if (targets.length === 0)
    return names.some((n) => normalizeTitle(torrentTitle).startsWith(n + " "));

  const hay = new Set(normalizeTitle(torrentTitle).split(/\s+/));
  if (hay.size === 0) return false;

  for (const target of targets) {
    const tokens = target.tokens;
    const longest = tokens.reduce((a, b) => (b.length > a.length ? b : a), "");
    const present = tokens.filter((t) => hay.has(t));
    const required =
      tokens.length <= 2 ? tokens.length : Math.ceil(tokens.length * 0.8);
    if (present.length >= required && hay.has(longest)) return true;
  }
  return false;
}

/**
 * Pontuação de relevância (0..1) — usada para ordenar resultados.
 * 1.0 = todos os tokens presentes; 0 = nenhum.
 */
export function relevanceScore(
  torrentTitle: string,
  targetTitles: (string | undefined)[],
): number {
  const targets = targetTitles
    .map((t) => (t ?? "").trim())
    .filter(Boolean)
    .map((t) => titleTokens(t))
    .filter((t) => t.length > 0);
  if (targets.length === 0) return 1;

  const hay = new Set(normalizeTitle(torrentTitle).split(/\s+/));
  let best = 0;
  for (const tokens of targets) {
    const hit = tokens.filter((t) => hay.has(t)).length;
    best = Math.max(best, hit / tokens.length);
  }
  return best;
}
