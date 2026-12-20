import { listEpisodes, type TorrentFile } from "./torrentfiles";

/**
 * Constrói a lista `videos` (episódios) de uma meta de SÉRIE a partir da lista
 * de ficheiros do torrent.
 *
 * O id de cada vídeo é "<idDoItem>:<temporada>:<episódio>" — é exactamente o
 * que o Stremio pede depois em /stream/series/<id>.json, e é o que permite ao
 * addon saber qual stream escolher.
 *
 * Se o torrent não tiver lista de ficheiros (filme único), devolve [] — o
 * Stremio trata-o como um item sem episódios.
 */
export function buildVideosFromFiles(
  itemId: string,
  files: TorrentFile[] | null,
  fallbackTitle = "Episódio"
): { id: string; title: string; season: number; episode: number; released?: string }[] {
  if (!files || !files.length) return [];
  const episodes = listEpisodes(files);
  const out: { id: string; title: string; season: number; episode: number; released?: string }[] = [];

  // Agrupar por temporada (presumindo 1 quando o nome não diz).
  const bySeason = new Map<number, typeof episodes>();
  for (const e of episodes) {
    const s = e.season ?? 1;
    const list = bySeason.get(s) ?? [];
    list.push(e);
    bySeason.set(s, list);
  }

  for (const [season, list] of [...bySeason.entries()].sort((a, b) => a[0] - b[0])) {
    list
      .slice()
      .sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0))
      .forEach((e, idx) => {
        const ep = e.episode ?? idx + 1;
        out.push({
          id: `${itemId}:${season}:${ep}`,
          title: e.name.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[._]+/g, " ").trim() ||
            `${fallbackTitle} ${ep}`,
          season,
          episode: ep,
        });
      });
  }
  return out;
}
