// Parser da lista de ficheiros da página de um torrent do ext.to.
// Módulo isolado (sem browser) para poder ser testado contra HTML gravado.
//
// A página traz a lista completa em `#torrent_files` — é a fonte FIÁVEL para o
// `fileIdx`: o itorrents.org só tem os torrents que alguém lá deixou e falha na
// maioria dos lançamentos recentes.

import * as cheerio from "cheerio";
import type { TorrentFile } from "./torrentfiles";

/** Converte "934.2 MB" / "1.4 GB" em bytes. */
function parseHumanSize(s: string): number {
  const m = s.trim().match(/^([\d.,]+)\s*(B|KB|MB|GB|TB)?$/i);
  if (!m) return 0;
  const v = parseFloat(m[1].replace(",", "."));
  const u = (m[2] ?? "B").toUpperCase();
  const mult: Record<string, number> = {
    B: 1,
    KB: 1024,
    MB: 1024 ** 2,
    GB: 1024 ** 3,
    TB: 1024 ** 4,
  };
  return Math.round(v * (mult[u] ?? 1));
}

// Última célula de tamanho da linha (a 1.ª é a extensão: "MKV").
function rowSize(
  $: cheerio.CheerioAPI,
  nameTd: cheerio.Cheerio<never>
): number {
  const cells = nameTd
    .siblings("td.file-size-td")
    .map((_, t) => $(t).find("div.file-size").first().text().trim())
    .get();
  return parseHumanSize(cells[cells.length - 1] ?? "");
}

/**
 * Extrai a lista de ficheiros da página de um torrent do ext.to.
 * A ordem das linhas é a ordem dos ficheiros no .torrent (é essa que o Stremio
 * indexa em `fileIdx`); as pastas são prefixadas ao nome, como no campo `path`
 * do bencode. Devolve null se a página não tiver lista (torrent de 1 ficheiro).
 */
export function parseTorrentFilesHtml(html: string): TorrentFile[] | null {
  const $ = cheerio.load(html);
  const root = $("#torrent_files");
  if (!root.length) return null;

  const out: TorrentFile[] = [];

  // Cada pasta contém uma <table> interna com as linhas dos seus ficheiros.
  const walkFolder = (folderTd: cheerio.Cheerio<never>, prefix: string) => {
    folderTd
      .children("table")
      .children("tbody")
      .children("tr")
      .each((_, tr) => {
        const nameTd = $(tr).children("td.file-name-line-td").first();
        if (!nameTd.length) return;
        const label = nameTd.children("span.folder-name").first().text().trim();
        if (nameTd.hasClass("td-folder")) {
          if (label) walkFolder(nameTd as never, `${prefix}${label}/`);
          return;
        }
        const name = label || nameTd.find("span.folder-name a").first().text().trim();
        if (!name) return;
        out.push({ name: `${prefix}${name}`, size: rowSize($, nameTd as never) });
      });
  };

  root.children("table").children("tbody").children("tr").each((_, tr) => {
    const nameTd = $(tr).children("td.file-name-line-td").first();
    if (!nameTd.length) return;
    if (nameTd.hasClass("td-folder")) {
      const label = nameTd.children("span.folder-name").first().text().trim();
      if (label) walkFolder(nameTd as never, `${label}/`);
      return;
    }
    const name = nameTd.find("span.folder-name a").first().text().trim();
    if (!name) return;
    out.push({ name, size: rowSize($, nameTd as never) });
  });

  return out.length ? out : null;
}
