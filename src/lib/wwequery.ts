/**
 * Pedidos do catálogo WWE: data no pedido e regra do "último evento".
 *
 * Exemplos aceites:
 *  - "wwe 25 12 26"      → 25 de dezembro de 2026 (DD MM AA, com espaços)
 *  - "wwe 25.12.2026"    → idem (formato RuTracker)
 *  - "wwe 2026-12-25"    → idem (formato scene)
 *  - "wwe"               → o evento mais recente (ver latestWweDate na rota)
 *
 * Sem dependências: o módulo é testado diretamente pelo Node (tests/wwe-query.mjs).
 */

// Data no pedido: 2 separadores de [. - / espaço], ano com 2 ou 4 dígitos
// (ou ano primeiro, formato YYYY-MM-DD).
const DATE_RE = /(?<!\d)(\d{1,4})[.\-/ ](\d{1,2})[.\-/ ](\d{2,4})(?!\d)/;

const pad2 = (n: number | string) => String(n).padStart(2, "0");

export interface RequestDate {
  /** Data em ISO YYYY-MM-DD. */
  iso: string;
  /** Texto exato da data no pedido (ex.: "25 12 26"). */
  raw: string;
}

/** Lê a data de um pedido. Devolve null se não houver data válida. */
export function parseRequestDate(q: string): RequestDate | null {
  const m = q.match(DATE_RE);
  if (!m) return null;
  const isYMD = m[1].length === 4;
  if (!isYMD && m[1].length > 2) return null;

  const y = isYMD ? m[1] : m[3].length === 2 ? `20${m[3]}` : m[3];
  const mo = Number(m[2]);
  const d = Number(isYMD ? m[3] : m[1]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;

  return { iso: `${y}-${pad2(mo)}-${pad2(d)}`, raw: m[0] };
}

/** Variantes de pesquisa com a data escrita de formas diferentes no RuTracker. */
export function dateVariants(q: string): string[] {
  const p = parseRequestDate(q);
  if (!p) return [q];
  const [y, mo, d] = p.iso.split("-");

  const forms = new Set<string>();
  // DD.MM.AAAA (RuTracker) e AAAA.MM.DD (scene), também com hífenes.
  for (const sep of [".", "-"]) {
    forms.add(`${d}${sep}${mo}${sep}${y}`);
    forms.add(`${y}${sep}${mo}${sep}${d}`);
  }
  return [...forms].map((f) => q.replace(p.raw, f));
}

/** Junta um título ("wwe") à data ISO no formato DD.MM.AAAA. */
export function withDate(q: string, iso: string): string {
  return `${q.trim()} ${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}

/**
 * Escolhe o evento mais recente entre as datas extraídas dos títulos.
 * Ignora datas inválidas e datas futuras (ex.: erros de escrita nos títulos).
 */
export function pickLatestDate(
  isos: (string | null | undefined)[],
  today: string,
): string | null {
  let best: string | null = null;
  for (const d of isos) {
    if (!d || d > today) continue;
    if (!best || d > best) best = d;
  }
  return best;
}

