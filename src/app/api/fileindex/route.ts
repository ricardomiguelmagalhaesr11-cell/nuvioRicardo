import { desc } from "drizzle-orm";
import { db } from "@/db";
import { fileIndexCache } from "@/db/schema";
import { loadFileIndex, saveFileIndex } from "@/lib/fileindex-store";
import { selectEpisode } from "@/lib/torrentfiles";

export const dynamic = "force-dynamic";

/** Inspeção do cache persistente de listas de ficheiros. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const source = url.searchParams.get("source");
  const key = url.searchParams.get("key");
  const seasonRaw = url.searchParams.get("season");
  const episodeRaw = url.searchParams.get("episode");

  try {
    if (source && key) {
      const files = await loadFileIndex(source, key);
      const season = seasonRaw !== null ? Number(seasonRaw) : undefined;
      const episode = episodeRaw !== null ? Number(episodeRaw) : undefined;
      const hit =
        files && episode !== undefined
          ? selectEpisode(files, season, episode)
          : null;
      return Response.json({
        source,
        key,
        files: files ?? [],
        fileCount: files?.length ?? 0,
        fileIdx: hit?.fileIdx ?? null,
        fileName: hit?.name ?? null,
      });
    }
    const rows = await db
      .select({
        source: fileIndexCache.source,
        key: fileIndexCache.key,
        infoHash: fileIndexCache.infoHash,
        filesTotal: fileIndexCache.filesTotal,
        complete: fileIndexCache.complete,
        updatedAt: fileIndexCache.updatedAt,
      })
      .from(fileIndexCache)
      .orderBy(desc(fileIndexCache.updatedAt))
      .limit(50);
    return Response.json({ entries: rows, count: rows.length });
  } catch {
    return Response.json(
      { entries: [], count: 0, error: "Base de dados indisponível" },
      { status: 200 }
    );
  }
}

/**
 * Guarda uma listagem de ficheiros. Amostras parciais são rejeitadas — ver
 * `saveFileIndex` (era exatamente aqui que nascia o `fileIdx` errado do btdig).
 */
export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "JSON inválido" }, { status: 400 });
  }
  const source = typeof body.source === "string" ? body.source.slice(0, 40) : "manual";
  const key = typeof body.key === "string" ? body.key.slice(0, 200) : "";
  const files = Array.isArray(body.files)
    ? body.files
        .filter((f): f is string => typeof f === "string")
        .slice(0, 5000)
        .map((name) => ({ name: name.slice(0, 300), size: 0 }))
    : [];
  const filesTotal =
    typeof body.filesTotal === "number" && Number.isFinite(body.filesTotal)
      ? body.filesTotal
      : undefined;
  if (!key || !files.length)
    return Response.json({ error: "key e files são obrigatórios" }, { status: 400 });

  const complete = body.complete !== false && (filesTotal === undefined || filesTotal <= files.length);
  await saveFileIndex(source, key, files, {
    complete,
    filesTotal,
    infoHash: typeof body.infoHash === "string" ? body.infoHash : undefined,
  });
  return Response.json({
    ok: true,
    stored: complete,
    reason: complete ? "listagem completa guardada" : "amostra parcial ignorada",
  });
}
