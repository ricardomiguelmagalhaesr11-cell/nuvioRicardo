// Cache PERSISTENTE das listas de ficheiros dos torrents (PostgreSQL/Drizzle).
//
// Porquê: o `fileIdx` só é fiável quando a listagem está completa. O excerpt do
// btdig mostra 1–5 ficheiros de um torrent que pode ter dezenas; guardar essa
// amostra como se fosse a lista toda foi o que fez o addon apontar para o
// ficheiro errado ("#0" em vez de "#8", "readme.mkv" em vez do episódio).
//
// Regras:
//  - só listagens COMPLETAS são guardadas/aceites (`complete = true`);
//  - uma listagem completa nunca é substituída por uma mais curta;
//  - o cache é OPCIONAL: sem PostgreSQL (o LEIA-ME diz que não é necessário no
//    Windows) tudo continua a funcionar — o addon só perde a cache entre
//    arranques.

import type { TorrentFile } from "./torrentfiles";

let warned = false;

function canUseDb(): boolean {
  if (!process.env.DATABASE_URL) {
    if (!warned) {
      warned = true;
      console.log("[fileIdx] cache persistente desativada (sem DATABASE_URL)");
    }
    return false;
  }
  return true;
}

async function load() {
  const [{ db }, schema] = await Promise.all([
    import("@/db"),
    import("@/db/schema"),
  ]);
  return { db, schema };
}

function fail(where: string, error: unknown) {
  if (!warned) {
    warned = true;
    console.log(
      `[fileIdx] cache persistente indisponível (${where}):`,
      error instanceof Error ? error.message : String(error)
    );
  }
}

/** Lista de ficheiros completa guardada para um torrent desta fonte. */
export async function loadFileIndex(
  source: string,
  key: string
): Promise<TorrentFile[] | null> {
  if (!canUseDb()) return null;
  try {
    const { db, schema } = await load();
    const { and, eq } = await import("drizzle-orm");
    const rows = await db
      .select()
      .from(schema.fileIndexCache)
      .where(
        and(
          eq(schema.fileIndexCache.source, source),
          eq(schema.fileIndexCache.key, key),
          eq(schema.fileIndexCache.complete, true)
        )
      )
      .limit(1);
    const row = rows[0];
    if (!row || !Array.isArray(row.files) || !row.files.length) return null;
    return row.files;
  } catch (error) {
    fail("load", error);
    return null;
  }
}

/** Lista de ficheiros completa guardada para um infoHash (qualquer fonte). */
export async function loadFileIndexByHash(
  infoHash: string
): Promise<TorrentFile[] | null> {
  if (!canUseDb()) return null;
  try {
    const { db, schema } = await load();
    const { and, eq } = await import("drizzle-orm");
    const rows = await db
      .select()
      .from(schema.fileIndexCache)
      .where(
        and(
          eq(schema.fileIndexCache.infoHash, infoHash.toLowerCase()),
          eq(schema.fileIndexCache.complete, true)
        )
      )
      .limit(1);
    const row = rows[0];
    if (!row || !Array.isArray(row.files) || !row.files.length) return null;
    return row.files;
  } catch (error) {
    fail("loadByHash", error);
    return null;
  }
}

/**
 * Guarda a lista de ficheiros. Amostras parciais (`complete = false`) ou listas
 * mais curtas do que o total conhecido são ignoradas de propósito.
 */
export async function saveFileIndex(
  source: string,
  key: string,
  files: TorrentFile[],
  opts: { complete?: boolean; infoHash?: string; filesTotal?: number } = {}
): Promise<void> {
  const complete = opts.complete !== false;
  const known = opts.filesTotal;
  if (!complete || (known !== undefined && known > files.length)) return;
  if (!files.length || files.length > 5000) return;
  if (!canUseDb()) return;
  try {
    const { db, schema } = await load();
    const { and, eq } = await import("drizzle-orm");
    const existing = await db
      .select({ total: schema.fileIndexCache.filesTotal })
      .from(schema.fileIndexCache)
      .where(
        and(
          eq(schema.fileIndexCache.source, source),
          eq(schema.fileIndexCache.key, key)
        )
      )
      .limit(1);
    const current = existing[0]?.total ?? 0;
    if (current > files.length) return;

    const values = {
      source,
      key,
      infoHash: opts.infoHash?.toLowerCase() ?? null,
      filesTotal: known ?? files.length,
      files,
      complete: true,
      updatedAt: new Date(),
    };
    await db
      .insert(schema.fileIndexCache)
      .values(values)
      .onConflictDoUpdate({
        target: [schema.fileIndexCache.source, schema.fileIndexCache.key],
        set: {
          files: values.files,
          filesTotal: values.filesTotal,
          infoHash: values.infoHash,
          complete: values.complete,
          updatedAt: values.updatedAt,
        },
      });
  } catch (error) {
    fail("save", error);
  }
}
