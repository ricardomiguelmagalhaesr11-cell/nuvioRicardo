export interface StremioManifest {
  id: string;
  version: string;
  name: string;
  description: string;
  logo?: string;
  resources: (
    | string
    | { name: string; types: string[]; idPrefixes?: string[] }
  )[];
  types: string[];
  catalogs: {
    type: string;
    id: string;
    name: string;
    extra?: { name: string; isRequired?: boolean }[];
  }[];
  idPrefixes: string[];
  behaviorHints?: Record<string, boolean>;
}

export function baseUrl(req: Request): string {
  const host = req.headers.get("host") ?? "localhost:3000";
  const local = host.startsWith("localhost") || host.startsWith("127.");
  return `${local ? "http" : "https"}://${host}`;
}

export function manifest(base: string): StremioManifest {
  return {
    id: "org.stremio.rutracker",
    version: "2.1.1",
    name: "Nuvio Connect",
    description: "Só 1080p • Mais seeds primeiro • RuTracker.org, EXT.to, BTDig e Nyaa",
    logo: `${base}/logo.svg`,
    resources: [
      {
        name: "stream",
        types: ["movie", "series"],
        idPrefixes: ["tt", "wwe-", "bt-", "rt-", "ny-", "ex-"],
      },
      { name: "catalog", types: ["movie", "series"] },
      {
        name: "meta",
        types: ["movie", "series"],
        idPrefixes: ["wwe-", "bt-", "rt-", "ny-", "ex-"],
      },
    ],
    types: ["movie", "series"],
    catalogs: [
      {
        type: "movie",
        id: "rutracker-search",
        name: "RuTracker",
        extra: [{ name: "search", isRequired: true }],
      },
      {
        type: "series",
        id: "rutracker-search",
        name: "RuTracker",
        extra: [{ name: "search", isRequired: true }],
      },
      {
        type: "movie",
        id: "ext",
        name: "EXT.to — pesquisa livre (todas as categorias)",
        extra: [{ name: "search", isRequired: true }],
      },
      {
        type: "series",
        id: "ext",
        name: "EXT.to — pesquisa livre (todas as categorias)",
        extra: [{ name: "search", isRequired: true }],
      },
      {
        type: "movie",
        id: "wwe",
        name: "WWE — RuTracker + EXT.to (data, ex.: 25 12 26; só \"wwe\" = último evento)",
        extra: [{ name: "search", isRequired: true }],
      },
      {
        type: "movie",
        id: "wwe-ext",
        name: "WWE EXT.to + RuTracker — pesquisar por data (só \"wwe\" = último evento)",
        extra: [{ name: "search", isRequired: true }],
      },
      {
        type: "movie",
        id: "btdig",
        name: "BTDig — pesquisa livre (qualquer texto)",
        extra: [{ name: "search", isRequired: true }],
      },
      {
        type: "series",
        id: "btdig",
        name: "BTDig — pesquisa livre (qualquer texto)",
        extra: [{ name: "search", isRequired: true }],
      },
      {
        type: "movie",
        id: "nyaa",
        name: "Nyaa — Anime (pesquisa ou link nyaa.si/view/…)",
        extra: [{ name: "search", isRequired: true }],
      },
      {
        type: "series",
        id: "nyaa",
        name: "Nyaa — Anime (pesquisa ou link nyaa.si/view/…)",
        extra: [{ name: "search", isRequired: true }],
      },
    ],
    idPrefixes: ["tt", "wwe-", "bt-", "rt-", "ny-", "ex-"],
    behaviorHints: { configurable: true, configurationRequired: true },
  };
}

export { decodeConfig } from "./access";
