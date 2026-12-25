import { desc } from "drizzle-orm";
import { db } from "@/db";
import { diagnosisCandidates, diagnosisRuns } from "@/db/schema";
import {
  evaluateRun,
  sortAccepted,
  type DiagnosisCandidateInput,
  type DiagnosisVerdict,
} from "@/lib/diagnosis";

export const dynamic = "force-dynamic";

const MAX_CANDIDATES = 60;

function toInt(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 999) return undefined;
  return n;
}

type ParsedBody = {
  query: string;
  season?: number;
  episode?: number;
  candidates: DiagnosisCandidateInput[];
};

function parseBody(raw: unknown): ParsedBody | { error: string } {
  if (!raw || typeof raw !== "object") return { error: "Corpo inválido" };
  const body = raw as Record<string, unknown>;
  const query = typeof body.query === "string" ? body.query.trim().slice(0, 200) : "";
  const season = toInt(body.season);
  const episode = toInt(body.episode);
  const list = Array.isArray(body.candidates) ? body.candidates : null;
  if (!list) return { error: "Lista de candidatos em falta" };
  if (list.length > MAX_CANDIDATES)
    return { error: `Demasiados candidatos (máx. ${MAX_CANDIDATES})` };
  const candidates: DiagnosisCandidateInput[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const title = typeof c.title === "string" ? c.title.trim().slice(0, 300) : "";
    if (!title) continue;
    const files = Array.isArray(c.files)
      ? c.files
          .filter((f): f is string => typeof f === "string")
          .slice(0, 2000)
          .map((f) => f.slice(0, 300))
      : undefined;
    candidates.push({
      source: typeof c.source === "string" ? c.source.slice(0, 40) : undefined,
      title,
      seeds: toInt(c.seeds) ?? 0,
      size: typeof c.size === "string" ? c.size.slice(0, 40) : undefined,
      ...(files?.length ? { files } : {}),
      ...(toInt(c.filesTotal) !== undefined ? { filesTotal: toInt(c.filesTotal) } : {}),
    });
  }
  if (!candidates.length) return { error: "Sem candidatos válidos" };
  return { query: query || "—", season, episode, candidates };
}

function serialize(v: DiagnosisVerdict) {
  return {
    ...v,
    rank: Number.isFinite(v.rank) ? v.rank : null,
  };
}

export async function GET() {
  try {
    const runs = await db
      .select()
      .from(diagnosisRuns)
      .orderBy(desc(diagnosisRuns.createdAt))
      .limit(12);
    return Response.json({ runs });
  } catch {
    return Response.json({ runs: [], error: "Base de dados indisponível" }, { status: 200 });
  }
}

export async function POST(req: Request) {
  let parsed: ParsedBody | { error: string };
  try {
    parsed = parseBody(await req.json());
  } catch {
    return Response.json({ error: "JSON inválido" }, { status: 400 });
  }
  if ("error" in parsed)
    return Response.json({ error: parsed.error }, { status: 400 });

  const verdicts = evaluateRun({
    query: parsed.query,
    season: parsed.season,
    episode: parsed.episode,
    candidates: parsed.candidates,
  });
  const accepted = verdicts.filter((v) => v.verdict === "aceite");
  const ordered = sortAccepted(verdicts);
  const fixedByPatch = verdicts.filter((v) => v.fixedByPatch).length;
  const summary = {
    query: parsed.query,
    season: parsed.season ?? null,
    episode: parsed.episode ?? null,
    total: verdicts.length,
    accepted: accepted.length,
    rejected: verdicts.length - accepted.length,
    fixedByPatch,
    order: ordered.map((v) => v.position),
  };

  try {
    const [run] = await db
      .insert(diagnosisRuns)
      .values({
        query: parsed.query,
        season: parsed.season ?? null,
        episode: parsed.episode ?? null,
        total: summary.total,
        accepted: summary.accepted,
        rejected: summary.rejected,
        fixedByPatch,
      })
      .returning();

    if (run) {
      await db.insert(diagnosisCandidates).values(
        verdicts.map((v) => ({
          runId: run.id,
          position: v.position,
          source: v.source,
          title: v.title,
          seeds: v.seeds,
          size: v.size,
          rank: Number.isFinite(v.rank) ? v.rank : null,
          rankLabel: v.rankLabel,
          is1080: v.is1080,
          is1080Legacy: v.is1080Legacy,
          fileIdx: v.fileIdx ?? null,
          fileIdxTrusted: v.fileIdxTrusted,
          fileName: v.fileName ?? null,
          verdict: v.verdict,
          reason: v.reason,
          legacyVerdict: v.legacyVerdict,
        }))
      );
    }

    return Response.json({
      run: run ?? null,
      summary,
      verdicts: verdicts.map(serialize),
      order: summary.order,
    });
  } catch (error) {
    console.error("[diagnose] db error", error);
    return Response.json({
      run: null,
      summary,
      verdicts: verdicts.map(serialize),
      order: summary.order,
      persisted: false,
    });
  }
}

export async function DELETE() {
  try {
    await db.delete(diagnosisRuns);
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 500 });
  }
}
