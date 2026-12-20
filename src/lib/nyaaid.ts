// Parsing centralizado dos ids do catalogo Nyaa.
//
// Formato: "ny-<infoHash 40 hex>-<viewId>-<titulo em base64url>"
//   ex.: ny-914f21da456a64bd2bc27b97f6d720413421f6cf-2183096-W1Rvb25zSHViXSBUb2t5byBSZXZlbmdlcnMgUzA0RTA2
//
// O id e gerado na rota de catalogo e consumido pelas rotas de meta e de
// stream. Este modulo e a UNICA fonte de verdade para o formato.
//
// NOTA: os itens do Nyaa sao PUBLICOS (DHT). Nao dependem de conta RuTracker
// nem de sessao/login.

export interface NyaaId {
  /** infoHash do torrent, em minusculas (40 caracteres hex). */
  hash: string;
  /** Id numerico da pagina do torrent (nyaa.si/view/<viewId>). */
  viewId: string;
  /** Titulo do torrent, ja descodificado. */
  title: string;
}

/** true se o id pertence ao catalogo Nyaa. */
export function isNyaaId(id: string): boolean {
  return /^ny-[0-9a-f]{40}-\d+-/i.test(id);
}

/** Separa o id Nyaa em (hash, viewId, titulo). null se o formato for invalido. */
export function parseNyaaId(id: string): NyaaId | null {
  const m = id.match(/^ny-([0-9a-f]{40})-(\d+)-(.+)$/i);
  if (!m) return null;
  let title = "";
  try {
    title = Buffer.from(m[3], "base64url").toString("utf-8");
  } catch {
    title = "";
  }
  return { hash: m[1].toLowerCase(), viewId: m[2], title };
}

/** Constroi o id do catalogo Nyaa a partir das partes. */
export function makeNyaaId(t: {
  hash: string;
  viewId: string;
  title: string;
}): string {
  const b64 = Buffer.from(t.title, "utf-8").toString("base64url");
  return `ny-${t.hash.toLowerCase()}-${t.viewId}-${b64}`;
}
