import { titleVariants } from "./titles";

export interface IMDBInfo {
  title: string;
  year: string;
  type: string; // "movie" | "series"
  originalTitle?: string;
}

import { withTimeout } from "./timeout";
type Kind = "movie" | "series";
export type SuggesterResult = {
  imdbId: string;
  title: string;
  year?: string;
  type: Kind;
};
const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
export function cached<T>(
  key: string,
  load: () => Promise<T>,
  ttl = 3600000,
): Promise<T> {
  const old = cache.get(key);
  if (old && old.expires > Date.now()) return old.value as Promise<T>;
  const entry = { expires: Date.now() + ttl, value: load() };
  cache.set(key, entry);
  if (cache.size > 600) cache.delete(cache.keys().next().value!);
  entry.value.then(
    (v) => {
      if (!v || (Array.isArray(v) && !v.length))
        entry.expires = Date.now() + 12000;
    },
    () => {
      if (cache.get(key) === entry) cache.delete(key);
    },
  );
  return entry.value;
}
async function json(url: string, ms = 2900) {
  try {
    const r = await fetch(url, {
      signal: AbortSignal.timeout(ms),
      headers: {
        "User-Agent": "NuvioConnect/2.0 (metadata lookup)",
        Accept: "application/json",
      },
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}
function cinema(id: string, kind: Kind) {
  return cached(
    `meta:${kind}:${id}`,
    async () => {
      const m = (
        await json(`https://v3-cinemeta.strem.io/meta/${kind}/${id}.json`)
      )?.meta;
      return m?.name &&
        (!m.imdb_id || m.imdb_id === id) &&
        (!m.type || m.type === kind)
        ? m
        : null;
    },
    900000,
  );
}
async function original(id: string, kind: Kind, tmdb?: number) {
  const api = process.env.TMDB_API_KEY;
  const sq = encodeURIComponent(
    `SELECT ?title WHERE { ?item wdt:P345 "${id}"; wdt:P1476 ?title. } LIMIT 1`,
  );
  const tasks = [
    json(
      `https://query.wikidata.org/sparql?format=json&query=${sq}`,
      1700,
    ).then((j) => j?.results?.bindings?.[0]?.title?.value),
  ];
  if (kind === "series")
    tasks.unshift(
      json(`https://api.tvmaze.com/lookup/shows?imdb=${id}`, 1600).then(
        (j) => j?.name,
      ),
    );
  if (tmdb && api)
    tasks.unshift(
      json(
        `https://api.themoviedb.org/3/${kind === "series" ? "tv" : "movie"}/${tmdb}?api_key=${encodeURIComponent(api)}`,
        1600,
      ).then((j) => j?.original_title || j?.original_name),
    );
  return Promise.any(
    tasks.map(async (task) => {
      const v = await task;
      if (typeof v === "string" && v.trim()) return v.trim();
      throw new Error();
    }),
  ).catch(() => null);
}
export async function getIMDBInfo(
  id: string,
  preferredType?: Kind,
): Promise<IMDBInfo | null> {
  if (!/^tt[0-9]{5,12}$/.test(id)) return null;
  const kind = preferredType || "movie";
  const [m, records] = await Promise.all([
    cinema(id, kind),
    withTimeout(fetchSuggestion(id), 850),
  ]);
  const rec = records?.find((r) => r.id === id);
  const canonical = rec && suggestionType(rec);
  if (canonical && preferredType && canonical !== kind) return null;
  const type = canonical || kind;
  const data = type === kind ? m : await cinema(id, type);
  const title = data?.name || rec?.l;
  if (typeof title !== "string" || !title) return null;
  const alt =
    data?.original_name ||
    data?.original_title ||
    (await withTimeout(
      cached("original:" + id, () => original(id, type, data?.moviedb_id)),
      350,
    ));
  return {
    title,
    year: String(data?.year || data?.releaseInfo || rec?.y || ""),
    type,
    originalTitle: alt || title,
  };
}
/** Tipo canónico a partir do `qid`/`q` devolvido pelo Suggestion. */
function suggestionType(
  rec: Record<string, unknown>,
): "movie" | "series" | null {
  const qid = typeof rec.qid === "string" ? rec.qid.toLowerCase() : "";
  const q = typeof rec.q === "string" ? rec.q.toLowerCase() : "";
  const s = `${qid} ${q}`;
  if (
    /\btvseries\b|\btv series\b|\btvminiseries\b|\btv episode\b|\btv special\b/.test(
      s,
    )
  )
    return "series";
  if (/\bmovie\b|\btv movie\b/.test(s)) return "movie";
  return null;
}

function fetchSuggestion(query: string): Promise<Record<string, unknown>[]> {
  const q = query.trim().toLowerCase().replace(/\s+/g, "_");
  return cached("suggest:" + q, async () => {
    const res = await json(
      `https://v2.sg.media-imdb.com/suggestion/${encodeURIComponent(q[0] || "t")}/${encodeURIComponent(q)}.json`,
      2100,
    );
    return Array.isArray(res?.d)
      ? res.d.filter((r: Record<string, unknown>) => typeof r?.id === "string")
      : [];
  });
}
export async function getIMDBIdType(id: string) {
  const rec = (await fetchSuggestion(id)).find((r) => r.id === id);
  return rec ? suggestionType(rec) : null;
}
export function searchTitles(query: string, kind: Kind) {
  return cached(
    "lookup:" + kind + ":" + query.toLowerCase(),
    async () => {
      const main = json(
        `https://v3-cinemeta.strem.io/catalog/${kind}/top/search=${encodeURIComponent(query)}.json`,
        3000,
      ).then((d) => {
        const rows: SuggesterResult[] = [];
        if (Array.isArray(d?.metas))
          for (const m of d.metas) {
            if (/^tt\d+$/.test(m.id) && m.name && m.type === kind)
              rows.push({
                imdbId: m.id,
                title: m.name,
                type: kind,
                year: String(m.releaseInfo || m.year || ""),
              });
          }
        return rows;
      });
      const backup = suggestByTitle(query, kind);
      const fast = await withTimeout(main, 700);
      if (fast?.length) return fast;
      const alt = await backup;
      return alt.length ? alt : await main;
    },
    600000,
  );
}
export async function suggestByTitle(
  query: string,
  wantType: "movie" | "series",
  year?: string,
): Promise<SuggesterResult[]> {
  const q = query.trim();
  if (!q) return [];
  const list = await fetchSuggestion(q);
  const out: SuggesterResult[] = [];
  for (const rec of list) {
    const id = rec.id as string;
    const label = typeof rec.l === "string" ? rec.l : "";
    const yr = typeof rec.y === "number" ? String(rec.y) : undefined;
    if (!id.startsWith("tt") || !label) continue;
    // Validação de tipo: o Suggestion devolve "movie", "tvSeries",
    // "short", "video", "tvMovie", "tvMiniSeries"…
    const kind = suggestionType(rec);
    if (!kind) continue;
    if (kind !== wantType) continue;
    if (year && yr && yr !== year) continue;
    out.push({
      imdbId: id,
      title: label,
      ...(yr ? { year: yr } : {}),
      type: wantType,
    });
  }
  return out;
}

// Build search queries for RuTracker
export function buildSearchQueries(
  info: IMDBInfo,
  season?: number,
  episode?: number,
): string[] {
  const queries: string[] = [];
  const title = info.title;
  const year = info.year?.split("–")[0]?.split("-")[0]?.trim() || "";

  // Título ORIGINAL (nome no país de origem) — os trackers/motores de busca
  // indexam-no muitas vezes em vez do título localizado (ex.: "Escándalo,
  // relato de una obsesión" em vez de "Scandal: Story of an Obsession").
  const norm = (s: string) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const original = (info.originalTitle || "").trim();
  const alt = original && norm(original) !== norm(title) ? original : "";
  // Base curta antes de ":" / "," / " - " (ex.: "Escándalo" de "Escándalo,
  // relato de una obsesión") — é assim que muitos lançamentos são titulados.
  const altHead = alt
    ? (alt.split(/\s*[:—–-]\s*|\s*,\s*/)[0] ?? "").trim()
    : "";
  const altShort =
    altHead.length >= 4 &&
    norm(altHead) !== norm(alt) &&
    norm(altHead) !== norm(title)
      ? altHead
      : "";

  /** Acrescenta as variantes de pesquisa (com/sem hífen) de um título. */
  const pushVariants = (base: string, suffix = "") => {
    for (const v of titleVariants(base)) {
      const q = suffix ? `${v} ${suffix}` : v;
      if (!queries.includes(q)) queries.push(q);
    }
  };

  if (info.type === "movie") {
    // For movies, search with title + year
    if (year) {
      pushVariants(title, year);
    }
    pushVariants(title);
    if (alt) {
      if (year) pushVariants(alt, year);
      pushVariants(alt);
      if (altShort) pushVariants(altShort, year);
    }
  } else {
    // For series, include season info
    if (season !== undefined) {
      const seasonPadded = String(season).padStart(2, "0");
      const seasonSuffix = `S${seasonPadded}`;
      pushVariants(title, `сезон ${season}`);
      if (alt) pushVariants(alt, `сезон ${season}`);
      // ── Procura do EPISÓDIO: variantes com/sem "SxxEyy" ──
      if (episode !== undefined) {
        const episodePadded = String(episode).padStart(2, "0");
        const epSuffix = `${seasonSuffix}E${episodePadded}`;
        pushVariants(title, epSuffix);
        if (alt) pushVariants(alt, epSuffix);
        // Versão COM a marca de episódio (o tracker indexa "S01E01" colado
        // ao título: "ArcaneS01E01") — a forma sem separador é a que mais
        // resultados traz nos fóruns de séries.
        pushVariants(title, episodePadded);
      }
      // ── Procura da TEMPORADA: variantes com/sem "Sxx" ──
      pushVariants(title, seasonSuffix);
      pushVariants(title, `season ${season}`);
      pushVariants(title, `сезон ${season}`);
      if (alt) {
        pushVariants(alt, seasonSuffix);
        pushVariants(alt, `${season} temporada`);
      }
      if (altShort) pushVariants(altShort, seasonSuffix);
    }
    // ── Procura da SÉRIE INTEIRA (sem marcadores de temporada) ──
    pushVariants(title);
    if (alt) pushVariants(alt);
    if (altShort) pushVariants(altShort);
  }

  return queries;
}

// ─── Wrestling (WWE / AEW / etc.) ────────────────────────────────────────────
// No RuTracker (fórum f=343 "Professional Wrestling") os episódios não têm
// SxxExx: são identificados pela DATA de exibição no título
// ("WWE Raw 15.06.2026", scene: "WWE.Raw.2024.06.17...").

const WRESTLING_RE =
  /\b(WWE|WWF|AEW|NXT|ROH|TNA|NJPW|SmackDown|WrestleMania|Royal\s+Rumble|SummerSlam|Survivor\s+Series|Money\s+in\s+the\s+Bank|Elimination\s+Chamber|Hell\s+in\s+a\s+Cell|Ring\s+of\s+Honor|All\s+Elite|New\s+Japan|Lucha\s+Libre)\b/i;

const MONTHS_EN: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

/** Deteta se o título é de wrestling (WWE, AEW, PPVs, etc.). */
export function isWrestling(title: string): boolean {
  return WRESTLING_RE.test(title);
}

/**
 * Extrai a data do título de um torrent em ISO YYYY-MM-DD.
 * Formas suportadas: DD.MM.YYYY ("WWE Raw 15.06.2026"),
 * YYYY.MM.DD / YYYY-MM-DD / YYYY_MM_DD (scene) e "June 17, 2024".
 */
export function extractTitleDate(title: string): string | null {
  const pad2 = (n: number | string) => String(n).padStart(2, "0");
  const sep = "[._\\-/ ]";

  // YYYY.MM.DD (scene)
  let m = title.match(
    new RegExp(`(?<!\\d)(\\d{4})${sep}(\\d{1,2})${sep}(\\d{1,2})(?!\\d)`),
  );
  if (m) {
    const y = +m[1],
      mo = +m[2],
      d = +m[3];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31)
      return `${y}-${pad2(mo)}-${pad2(d)}`;
  }

  // DD.MM.YYYY (RuTracker)
  m = title.match(
    new RegExp(`(?<!\\d)(\\d{1,2})${sep}(\\d{1,2})${sep}(\\d{4})(?!\\d)`),
  );
  if (m) {
    const d = +m[1],
      mo = +m[2],
      y = +m[3];
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 1980 && y <= 2100)
      return `${y}-${pad2(mo)}-${pad2(d)}`;
  }

  // "June 17, 2024" / "Jun 17 2024"
  m = title.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t)?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})\b/i,
  );
  if (m) {
    const mo = MONTHS_EN[m[1].toLowerCase().replace(".", "")];
    const d = +m[2],
      y = +m[3];
    if (mo && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
  }

  // "17 June 2024" / "17th June, 2024"
  m = title.match(
    /\b(\d{1,2})(?:st|nd|rd|th)? (jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t)?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,? (\d{4})\b/i,
  );
  if (m) {
    const d = +m[1];
    const mo = MONTHS_EN[m[2].toLowerCase().replace(".", "")];
    const y = +m[3];
    if (mo && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
  }

  return null;
}

// Palavras que não ajudam a distinguir o show ("Monday Night Raw" → "Raw")
const WRESTLING_STOP = new Set([
  "the",
  "of",
  "and",
  "in",
  "pro",
  "wrestling",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "night",
]);

/** Palavras significativas do nome do show para comparar com títulos. */
export function wrestlingWords(title: string): string[] {
  return (title.toLowerCase().match(/[a-zа-яё0-9]+/g) ?? [])
    .filter((w) => w.length >= 3 && !WRESTLING_STOP.has(w))
    .map((w) => (w === "wwf" ? "wwe" : w));
}

function wrestlingTitleMatches(torrentTitle: string, words: string[]): boolean {
  // compara por "tronco" sem possessivo/plural: "night's"/"nights" = "night",
  // senão lançamentos scene ("...Sunday.Nights.Main.Event...") nunca batem certo.
  const stem = (w: string) =>
    w === "wwf" ? "wwe" : w.replace(/'s$/, "").replace(/s$/, "");
  const tokens = new Set(
    (torrentTitle.toLowerCase().match(/[a-zа-яё0-9]+/g) ?? []).map(stem),
  );
  return words.map(stem).every((w) => tokens.has(w));
}

function daysBetween(a: string, b: string): number {
  const ta = Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10));
  const tb = Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10));
  return Math.abs(Math.round((tb - ta) / 86_400_000));
}

export interface WrestlingFilter {
  words: string[];
  date?: string; // ISO — data de exibição do episódio pedido
  year?: string; // para PPVs/filmes
}

// Packs de temporadas / coleções completas NUNCA servem para wrestling
// ("WWE Raw Season 3", "Сезон 1", "S01", "Complete 2024", "все сезоны"...).
// Os episódios identificam-se pela DATA no título, não por temporadas.
export function isWrestlingPack(title: string): boolean {
  const t = title.toLowerCase();
  if (
    /\b(complete|collection|all\s+seasons|full\s+seasons?|pack)\b/.test(t) ||
    /\b(сезон|сезоны|сезонов)\b/.test(t) ||
    /\btemporadas?\b/.test(t) ||
    /\bS\d{1,2}(\s*-\s*S\d{1,2})?\b/i.test(title)
  )
    return true;
  // coleção de um ano inteiro ("Jan-Dec", "January to December")
  return /\bjan\b[\s\S]{0,40}\bdec\b|\bjanuary\b[\s\S]{0,60}\bdecember\b/.test(
    t,
  );
}

/**
 * Rank de um torrent de wrestling face ao pedido. REGRA DE WRESTLING:
 * só contam episódios individuais com DATA no título — packs de temporadas,
 * coleções completas e coisas sem data são sempre excluídos.
 * 0–0.25 → data certa (tolerância ±1 dia por fusos horários)
 * 1      → PPV/filme: ano certo no título
 * ∞      → excluir (outro episódio, pack, temporada completa…)
 */
export function rankWrestling(title: string, f: WrestlingFilter): number {
  if (isWrestlingPack(title)) return Infinity;
  if (!wrestlingTitleMatches(title, f.words)) return Infinity;
  if (f.date) {
    const d = extractTitleDate(title);
    if (!d) return Infinity; // sem data não se identifica o episódio → excluir
    const diff = daysBetween(d, f.date);
    // tolerância de 3 dias: lançamentos scene usam a data do domingo/rip
    // (ex. episódio ar 2026-09-04 aparece como "2026.09.06") e os episódios
    // semanais distam 7 dias, por isso ±3 nunca cria ambiguidade.
    return diff <= 3 ? diff * 0.25 : Infinity;
  }
  // PPV/filme (sem S/E): exige ano no título para não apanhar lixo antigo
  if (f.year) return title.includes(f.year) ? 1 : Infinity;
  return Infinity;
}

// Converte 1-3999 para numeração romana (PPVs: "WrestleMania XXXVIII" = 38)
export function toRoman(n: number): string | null {
  if (!Number.isInteger(n) || n < 1 || n > 3999) return null;
  const map: [number, string][] = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let out = "";
  for (const [v, s] of map)
    while (n >= v) {
      out += s;
      n -= v;
    }
  return out;
}

/**
 * Fallback de wrestling por NÚMERO do evento (sem data fiável no Cinemeta —
 * ex.: "WWE Saturday Night's Main Event 45 18.07.2026" quando o Stremio pede
 * S01E45). Aceita número arábico ("45") ou romano ("XLV") como palavra isolada.
 */
export function rankWrestlingByNumber(
  title: string,
  f: { words: string[]; episode: number },
): number {
  if (isWrestlingPack(title)) return Infinity;
  if (!wrestlingTitleMatches(title, f.words)) return Infinity;
  const roman = toRoman(f.episode);
  const numRe = new RegExp(`(?<!\\d)0*${f.episode}(?!\\d)(?![A-Za-z])`);
  const romRe = roman ? new RegExp(`(?<![A-Za-z])${roman}(?![A-Za-z])`) : null;
  return numRe.test(title) || (romRe ? romRe.test(title) : false)
    ? 2
    : Infinity;
}

/** Data de exibição (ISO) de um S/E via Cinemeta. */
export async function getEpisodeDate(
  imdbId: string,
  season: number,
  episode: number,
): Promise<string | null> {
  try {
    const videos: Record<string, unknown>[] =
      (await cinema(imdbId, "series"))?.videos ?? [];
    const v = videos.find(
      (v) => v.season === season && (v.episode ?? v.number) === episode,
    );
    return typeof v?.released === "string" ? v.released.slice(0, 10) : null;
  } catch {
    return null;
  }
}

// ─── Ranking por temporada/episódio ──────────────────────────────────────────
// Devolve um "rank" do torrent face ao pedido (S, E). Quanto menor melhor.
// 0      → episódio exato (S01E03)
// 0.5    → intervalo de episódios que cobre o pedido (S01E01-E05)
// 50     → pack da temporada (S01 / "Season 1") — SÓ se não houver episódios
// 60     → intervalo de temporadas que cobre a pedida (S01-S07)
// 100    → série completa ("Complete Series" / "все сезоны")
// ∞      → não corresponde (OUTRA temporada/episódio) — excluir.
export function rankTitle(
  title: string,
  season?: number,
  episode?: number,
): number {
  if (season === undefined) return 0; // filme / série inteira: tudo serve
  const t = title.toUpperCase();

  const epMarkers: { s: number; e: number }[] = [];
  const epRanges: { s: number; eFrom: number; eTo: number }[] = [];
  for (const m of t.matchAll(/\bS(\d{1,2})\s*E(\d{1,2})(?:-E?(\d{1,2}))?\b/g)) {
    const s = parseInt(m[1], 10);
    const e = parseInt(m[2], 10);
    const e2 = m[3] ? parseInt(m[3], 10) : undefined;
    if (e2 !== undefined) epRanges.push({ s, eFrom: e, eTo: e2 });
    else epMarkers.push({ s, e });
  }
  for (const m of t.matchAll(/\bS\s?(\d{1,2})\s+E\s?(\d{1,2})\b/g)) {
    epMarkers.push({ s: parseInt(m[1], 10), e: parseInt(m[2], 10) });
  }
  for (const m of t.matchAll(/\b(\d{1,2})x(\d{1,2})\b/gi)) {
    epMarkers.push({ s: parseInt(m[1], 10), e: parseInt(m[2], 10) });
  }
  // Formato russo/anime: "[01-24 ИЗ 24]" / "Эпизоды 1-12 ИЗ 24" / "[24 ИЗ 24]".
  // Animes e séries russas não usam numeração SxxEyy — os episódios são
  // numerados a partir de 1. Se o título não indica temporada nenhuma, o
  // intervalo pode pertencer a qualquer temporada (cada temporada de anime é
  // um tópico próprio no RuTracker), por isso mapeia-se para a pedida também.
  // "N ИЗ N" (número == total) é o pack completo → episódios 1..N;
  // "N ИЗ M" (N < M, em curso) → episódios 1..N disponíveis até agora.
  const hasExplicitSeason = epMarkers.length > 0 || /СЕЗОН|SEASON/.test(t);
  // Temporada declarada explicitamente no título (ex.: "[4 сезон]"). Precisa-se
  // de a extrair para mapear o "N из M" de um EPISÓDIO individual à temporada
  // certa. Sem isto, títulos como "[4 сезон] [02 из 12]" (episódio 2 da 4.ª
  // temporada) são vistos como pack (hasExplicitSeason) e nunca casam com o
  // episódio pedido — acabam com rank de pack (50) ou excluídos.
  let explicitSeason: number | undefined;
  {
    const sezWord =
      t.match(
        /(?:СЕЗОН|SEASON)(?![ЫSA-ZА-ЯЁ])\s*[:.№#]?\s*(\d{1,2})(?![0-9])(?!\s*[-–]\s*\d)/,
      ) ?? t.match(/(\d{1,2})\s*(?:-?Й\s*)?(?:СЕЗОН|SEASON)(?![ЫS])/);
    const sNum = t.match(/(?<![A-Z0-9])S0*(\d{1,2})(?![0-9])/i);
    if (sezWord) explicitSeason = parseInt(sezWord[1], 10);
    else if (sNum) explicitSeason = parseInt(sNum[1], 10);
  }
  const multiSeason =
    /(?:СЕЗОНЫ|SEASONS)\s*[:.]?\s*\d{1,2}\s*[-–,]\s*\d{1,2}/.test(t) ||
    /(?<![A-Z0-9])S\d{1,2}\s*-\s*S\d{1,2}(?![0-9])/.test(t);
  let explicitEpRanges = false;
  if (!multiSeason) {
    for (const m of t.matchAll(
      /(?<!СЕЗОН )(?<!СЕЗОН: )(?<!SEASON )(?<!SEASON: )\b(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\s*ИЗ\s*(\d{1,3})\b/g,
    )) {
      const a = parseInt(m[1], 10);
      const b = m[2] ? parseInt(m[2], 10) : a;
      const from = m[2] ? a : 1;
      const to = Math.max(a, b);
      if (to < from || from >= 1900) continue;
      if (explicitSeason !== undefined) {
        explicitEpRanges = true;
        if (!m[2] && explicitSeason > 1) {
          epMarkers.push({ s: explicitSeason, e: a });
          epRanges.push({ s: explicitSeason, eFrom: a, eTo: a });
        } else epRanges.push({ s: explicitSeason, eFrom: from, eTo: to });
        continue;
      }
      epRanges.push({ s: 1, eFrom: from, eTo: to });
      if (season !== undefined && season > 1 && !hasExplicitSeason)
        epRanges.push({ s: season, eFrom: from, eTo: to });
    }
    if (explicitSeason !== undefined) {
      for (const m of t.matchAll(
        /(?<![A-ZА-ЯЁ])(?:СЕРИИ|СЕРИЯ|ЭПИЗОДЫ|ЭПИЗОД|EPISODES|EPISODE|EPS?\.?)\s*[:.]?\s*(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?(?![0-9])/g,
      )) {
        const a = parseInt(m[1], 10);
        const b = m[2] ? parseInt(m[2], 10) : a;
        if (b < a || a >= 1900) continue;
        epRanges.push({ s: explicitSeason, eFrom: a, eTo: b });
        explicitEpRanges = true;
      }
    }
  }

  if (episode !== undefined) {
    for (const { s, e } of epMarkers)
      if (s === season && e === episode) return 0;
    for (const { s, eFrom, eTo } of epRanges)
      if (s === season && episode >= eFrom && episode <= eTo) return 0.5;
    if (explicitEpRanges && epRanges.some(({ s }) => s === season))
      return Infinity;
  }

  // fronteira de palavra ASCII + cirílico (t está em maiúsculas):
  // \b do JS não reconhece letras cirílicas, por isso usa-se lookahead.
  const wordB = "(?:^|[^0-9A-ZА-ЯЁ])";
  const wordE = "(?![0-9A-ZА-ЯЁ])";

  const hasSeasonEp =
    epMarkers.some(({ s }) => s === season) ||
    epRanges.some(({ s }) => s === season);

  // intervalos de temporadas (S1-S7, Seasons 1-7, СЕЗОНЫ 1-7)
  const seasonRanges: { from: number; to: number }[] = [];
  for (const m of t.matchAll(/\bS(\d{1,2})\s*-\s*S(\d{1,2})\b/gi)) {
    seasonRanges.push({ from: parseInt(m[1], 10), to: parseInt(m[2], 10) });
  }
  for (const m of t.matchAll(
    /\bSEASONS?\s*[:.]?\s*(\d{1,2})\s*[-–]\s*(\d{1,2})\b/gi,
  )) {
    seasonRanges.push({ from: parseInt(m[1], 10), to: parseInt(m[2], 10) });
  }
  for (const m of t.matchAll(
    /(?<![А-ЯЁ])СЕЗОНЫ?\s*[:.]?\s*(\d{1,2})\s*[-–]\s*(\d{1,2})(?![0-9])/gi,
  )) {
    seasonRanges.push({ from: parseInt(m[1], 10), to: parseInt(m[2], 10) });
  }
  const coveringRange = seasonRanges.find(
    (r) => season >= r.from && season <= r.to,
  );
  // intervalo existe mas não cobre a temporada pedida (ex.: "S2-S7" e pede-se S1)
  if (seasonRanges.length > 0 && !coveringRange) return Infinity;

  const exactSeasonPack =
    new RegExp(
      `${wordB}SEASON\\s*[:.]?\\s*0*${season}${wordE}(?!\\s*[-–]\\s*\\d)`,
      "i",
    ).test(t) ||
    new RegExp(
      `${wordB}СЕЗОН\\s*[:.]?\\s*0*${season}${wordE}(?!\\s*[-–]\\s*\\d)`,
      "i",
    ).test(t) ||
    new RegExp(`${wordB}${season}\\s*(?:-?Й\\s*)?СЕЗОН${wordE}`, "i").test(t) ||
    (!/\bS\d{1,2}\s*E/i.test(t) &&
      new RegExp(`${wordB}S0*${season}${wordE}`, "i").test(t));

  // intervalo de temporadas sem o formato "-" (ex.: "Seasons 1,2,3") que cubra
  const seasonRange = new RegExp(
    `${wordB}(?:SEASONS|СЕЗОНЫ)\\s*[:.]?\\s*(?:\\d{1,2}\\s*[,&]\\s*)*0*${season}(?![0-9])`,
    "i",
  ).test(t);

  const fullSeries =
    new RegExp(`${wordB}COMPLETE${wordE}`, "i").test(t) ||
    new RegExp(`${wordB}ALL\\s+SEASONS${wordE}`, "i").test(t) ||
    new RegExp(`${wordB}FULL\\s+SERIES${wordE}`, "i").test(t) ||
    new RegExp(`${wordB}ВСЕ\\s+СЕЗОНЫ${wordE}`, "i").test(t) ||
    new RegExp(`${wordB}ПОЛНЫЕ?${wordE}|${wordB}ПОЛНОЕ${wordE}`, "i").test(t) ||
    coveringRange?.from === 1; // "S1-S7": pacote começa na 1ª temporada → completo

  if (episode !== undefined) {
    // Penaliza fortemente packs de temporada/serie completa quando se pede
    // um episódio concreto — só aparecem se não houver episódios individuais.
    if (exactSeasonPack) return 50;
    if (fullSeries) return 100;
    if (coveringRange) return 50;
    if (seasonRange) return 60;
  } else {
    if (exactSeasonPack) return 0;
    if (fullSeries) return 1;
    if (coveringRange) return 1;
    if (seasonRange) return 0.5;
    if (hasSeasonEp) return 2; // episódios individuais dessa temporada
  }

  return Infinity;
}
