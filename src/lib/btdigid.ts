// Parsing centralizado dos ids do catálogo BTDig.
//
// Formato: "bt-<infoHash 40 hex>-<titulo em base64url>"
//   ex.: bt-5746012d3331874717b5c2f6303f188b153064f0-QW54aW91cyBQYW5kYSAtIE9tZWdsZSBHYW1lIENvbGxlY3Rpb24
//
// O id é gerado na rota de catálogo e consumido pelas rotas de meta e de
// stream. Este módulo é a ÚNICA fonte de verdade para o formato, para que
// movie e series nunca interpretem o id de forma diferente.
//
// NOTA: os itens BTDig são PÚBLICOS (DHT). Não dependem de conta RuTracker
// nem de sessão/login — ver as rotas de meta e stream.

export interface BtdigId {
  /** infoHash do torrent, em minúsculas (40 caracteres hex). */
  hash: string;
  /** Título do torrent, já descodificado. */
  title: string;
}

/** true se o id pertence ao catálogo BTDig. */
export function isBtdigId(id: string): boolean {
  return /^bt-[0-9a-f]{40}-/i.test(id);
}

/**
 * Separa o id BTDig em (infoHash, título).
 * Devolve null se o id não tiver o formato esperado.
 */
export function parseBtdigId(id: string): BtdigId | null {
  const m = id.match(/^bt-([0-9a-f]{40})-(.+)$/i);
  if (!m) return null;
  let title = "";
  try {
    title = Buffer.from(m[2], "base64url").toString("utf-8");
  } catch {
    title = "";
  }
  return { hash: m[1].toLowerCase(), title };
}
