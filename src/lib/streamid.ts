// Separação do id do Stremio em (id base, temporada, episódio).
//
// O Stremio pede SEMPRE os streams de uma série com o sufixo ":temporada:episódio"
// (ex.: "rt-6351137:1:1.json"). Os ids dos catálogos ("rt-", "bt-", "wwe-ex-")
// NÃO podem conter ":" — daí ser preciso retirar o sufixo ANTES de usar o id.

export interface StreamId {
  /** Id base, sem o sufixo ":season:episode" e sem o ".json". */
  id: string;
  season?: number;
  episode?: number;
}

/**
 * Separa "rt-6351137:1:1" → { id: "rt-6351137", season: 1, episode: 1 }.
 * Ids sem sufixo são devolvidos intactos (com season/episode a undefined).
 * O sufixo só é considerado se os segmentos forem numéricos.
 */
export function parseStreamId(rawId: string): StreamId {
  const id = rawId.replace(/\.json$/, "");
  const parts = id.split(":");
  if (parts.length === 1) return { id };

  const num = (s: string | undefined) => {
    if (s === undefined) return undefined;
    if (!/^\d{1,4}$/.test(s)) return undefined;
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? n : undefined;
  };

  const season = num(parts[1]);
  const episode = num(parts[2]);

  // "id:1:2" → ok.  "id:abc" → não é sufixo de episódio (o id fica inteiro).
  if (season === undefined && episode === undefined) return { id };
  return {
    id: parts[0],
    ...(season !== undefined ? { season } : {}),
    ...(episode !== undefined ? { episode } : {}),
  };
}
