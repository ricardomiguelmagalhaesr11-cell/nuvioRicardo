import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";

type CachedTorrentFile = {
  name: string;
  size: number;
};

/** Histórico das execuções do diagnóstico. */
export const diagnosisRuns = pgTable(
  "diagnosis_runs",
  {
    id: serial("id").primaryKey(),
    query: varchar("query", { length: 200 }).notNull(),
    season: integer("season"),
    episode: integer("episode"),
    total: integer("total").notNull().default(0),
    accepted: integer("accepted").notNull().default(0),
    rejected: integer("rejected").notNull().default(0),
    fixedByPatch: integer("fixed_by_patch").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("diagnosis_runs_created_at_idx").on(table.createdAt)]
);

/** Resultado individual de cada candidato numa execução do diagnóstico. */
export const diagnosisCandidates = pgTable(
  "diagnosis_candidates",
  {
    id: serial("id").primaryKey(),
    runId: integer("run_id")
      .notNull()
      .references(() => diagnosisRuns.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    source: varchar("source", { length: 40 }).notNull(),
    title: varchar("title", { length: 300 }).notNull(),
    seeds: integer("seeds").notNull().default(0),
    size: varchar("size", { length: 40 }).notNull().default("—"),
    rank: real("rank"),
    rankLabel: varchar("rank_label", { length: 40 }).notNull(),
    is1080: boolean("is_1080").notNull().default(false),
    is1080Legacy: boolean("is_1080_legacy").notNull().default(false),
    fileIdx: integer("file_idx"),
    fileIdxTrusted: boolean("file_idx_trusted").notNull().default(false),
    fileName: varchar("file_name", { length: 300 }),
    verdict: varchar("verdict", { length: 20 }).notNull(),
    reason: text("reason").notNull(),
    legacyVerdict: varchar("legacy_verdict", { length: 20 }).notNull(),
  },
  (table) => [
    index("diagnosis_candidates_run_id_idx").on(table.runId),
    index("diagnosis_candidates_run_position_idx").on(table.runId, table.position),
  ]
);

/** Cache de listagens completas de ficheiros dos torrents. */
export const fileIndexCache = pgTable(
  "file_index_cache",
  {
    source: varchar("source", { length: 40 }).notNull(),
    key: varchar("key", { length: 200 }).notNull(),
    infoHash: varchar("info_hash", { length: 64 }),
    filesTotal: integer("files_total").notNull(),
    files: jsonb("files").$type<CachedTorrentFile[]>().notNull(),
    complete: boolean("complete").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.source, table.key] }),
    index("file_index_cache_info_hash_idx").on(table.infoHash),
    index("file_index_cache_updated_at_idx").on(table.updatedAt),
  ]
);
