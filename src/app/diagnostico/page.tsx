"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

interface Verdict {
  position: number;
  source: string;
  title: string;
  seeds: number;
  size: string;
  rank: number | null;
  rankLabel: string;
  is1080: boolean;
  is1080Legacy: boolean;
  fileIdx?: number;
  fileIdxTrusted: boolean;
  fileName?: string;
  legacyFileIdx?: number;
  legacyFileName?: string;
  verdict: "aceite" | "rejeitado";
  reason: string;
  legacyVerdict: "aceite" | "rejeitado";
  fixedByPatch: boolean;
}

interface Summary {
  query: string;
  season: number | null;
  episode: number | null;
  total: number;
  accepted: number;
  rejected: number;
  fixedByPatch: number;
  order: number[];
}

interface RunRow {
  id: number;
  query: string;
  season: number | null;
  episode: number | null;
  total: number;
  accepted: number;
  rejected: number;
  fixedByPatch: number;
  createdAt: string;
}

// Caso reportado: "Dexter: Resurrection" S02E09 (títulos e ficheiros vieram do
// registo da consola e da página do ext.to). O formato de cada linha é:
//   FONTE | TÍTULO | SEEDS | TOTAL DE FICHEIROS | FICHEIROS (separados por ;)
const FIXTURE = [
  "EXT.to | Dexter.Resurrection.S02.1080p.Ru.Ultradox | 10 | 10 | Dexter.Resurrection.S02E01.1080p.Ru.Ultradox.mkv; Dexter.Resurrection.S02E02.1080p.Ru.Ultradox.mkv; Dexter.Resurrection.S02E03.1080p.Ru.Ultradox.mkv; Dexter.Resurrection.S02E04.1080p.Ru.Ultradox.mkv; Dexter.Resurrection.S02E05.1080p.Ru.Ultradox.mkv; Dexter.Resurrection.S02E06.1080p.Ru.Ultradox.mkv; Dexter.Resurrection.S02E07.1080p.Ru.Ultradox.mkv; Dexter.Resurrection.S02E08.1080p.Ru.Ultradox.mkv; Dexter.Resurrection.S02E09.1080p.Ru.Ultradox.mkv; Dexter.Resurrection.S02E10.1080p.Ru.Ultradox.mkv",
  "EXT.to | Dexter.Resurrection.S02E01-E09.HD1080p.WEBRip.Rus | 3 | 9 | Dexter.Resurrection.S02E01.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.S02E02.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.S02E03.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.S02E04.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.S02E05.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.S02E06.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.S02E07.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.S02E08.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.S02E09.HD1080p.WEBRip.Rus.mkv",
  "EXT.to | Dexter.Resurrection.s02.HD1080p.WEBRip.Rus | 1 | 10 | Dexter.Resurrection.s02e01.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.s02e02.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.s02e03.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.s02e04.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.s02e05.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.s02e06.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.s02e07.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.s02e08.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.s02e09.HD1080p.WEBRip.Rus.mkv; Dexter.Resurrection.s02e10.HD1080p.WEBRip.Rus.mkv",
  "BTDig | Dexter.Resurrection.S02.1080p.Ru.Ultradox | 0 | 10 | Dexter.Resurrection.S02E09.1080p.Ru.Ultradox.mkv",
  "BTDig | Dexter.Resurrection.S02.1080p.Ru.Ultradox | 0 | 2 | Dexter.Resurrection.S02.1080p.Ru.Ultradox.nfo; readme.mkv",
  "BTDig | Dexter.Resurrection.S02E09.1080p.Ru.Ultradox.mkv | 0 | 1 | Dexter.Resurrection.S02E09.1080p.Ru.Ultradox.mkv",
  "BTDig | Dexter.Resurrection.S02E10.1080p.ColdFilm.mkv | 0 | 1 | Dexter.Resurrection.S02E10.1080p.ColdFilm.mkv",
  "BTDig | Dexter.Resurrection.S02E08.1080p.WEB.h264-DiRT | 0 | 1 | Dexter.Resurrection.S02E08.1080p.WEB.h264-DiRT.mkv",
  "RuTracker | Декстер: Воскрешение / Dexter: Resurrection / Сезон: 2 / Серии: 1-8 из 10 (Маркос Сига, Эрик) | 3 | 8 | Декстер: Воскрешение / Сезон 2 / Серии 1-8 из 10",
].join("\n");

const EXAMPLE_TEXT = FIXTURE;

function parseCandidates(text: string) {
  const out: {
    source: string;
    title: string;
    seeds: number;
    filesTotal?: number;
    files?: string[];
  }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split("|").map((p) => p.trim());
    const source = parts.length > 1 ? parts[0] : "manual";
    const rest = parts.length > 1 ? parts.slice(1) : parts;
    const title = rest[0] ?? "";
    if (!title) continue;
    const seeds = rest.length > 1 ? Number.parseInt(rest[1], 10) : 0;
    const total = rest.length > 2 ? Number.parseInt(rest[2], 10) : NaN;
    const files =
      rest.length > 3
        ? rest
            .slice(3)
            .join("|")
            .split(";")
            .map((f) => f.trim())
            .filter(Boolean)
        : [];
    out.push({
      source: source || "manual",
      title,
      seeds: Number.isFinite(seeds) ? seeds : 0,
      ...(Number.isFinite(total) ? { filesTotal: total } : {}),
      ...(files.length ? { files } : {}),
    });
  }
  return out;
}

function Pill({
  tone,
  children,
}: {
  tone: "ok" | "bad" | "warn" | "neutral";
  children: React.ReactNode;
}) {
  const tones: Record<string, string> = {
    ok: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
    bad: "border-rose-400/40 bg-rose-400/10 text-rose-300",
    warn: "border-amber-400/40 bg-amber-400/10 text-amber-200",
    neutral: "border-white/15 bg-white/5 text-zinc-300",
  };
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

export default function DiagnosticoPage() {
  const [query, setQuery] = useState("Dexter: Resurrection");
  const [season, setSeason] = useState("2");
  const [episode, setEpisode] = useState("9");
  const [text, setText] = useState(EXAMPLE_TEXT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [persisted, setPersisted] = useState(true);

  const parsed = useMemo(() => parseCandidates(text), [text]);

  const loadRuns = useCallback(async () => {
    try {
      const res = await fetch("/api/diagnose", { cache: "no-store" });
      const data = (await res.json()) as { runs?: RunRow[] };
      setRuns(data.runs ?? []);
    } catch {
      setRuns([]);
    }
  }, []);

  const run = useCallback(
    async (silent = false) => {
      setBusy(true);
      setError(null);
      try {
        const res = await fetch("/api/diagnose", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query,
            season: season === "" ? undefined : Number(season),
            episode: episode === "" ? undefined : Number(episode),
            candidates: parseCandidates(text),
          }),
        });
        const data = (await res.json()) as {
          error?: string;
          verdicts?: Verdict[];
          summary?: Summary;
          persisted?: boolean;
        };
        if (!res.ok || data.error) {
          setError(data.error ?? "Falha ao avaliar");
          setVerdicts([]);
          setSummary(null);
          return;
        }
        setVerdicts(data.verdicts ?? []);
        setSummary(data.summary ?? null);
        setPersisted(data.persisted !== false);
        void loadRuns();
      } catch (e) {
        if (!silent) setError("Falha de ligação ao servidor.");
      } finally {
        setBusy(false);
      }
    },
    [query, season, episode, text, loadRuns]
  );

  useEffect(() => {
    void loadRuns();
    void run(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ordered = useMemo(() => {
    if (!summary) return [];
    return summary.order
      .map((i) => verdicts[i])
      .filter((v): v is Verdict => Boolean(v));
  }, [summary, verdicts]);

  const cards = summary
    ? [
        { label: "Candidatos", value: summary.total, tone: "neutral" as const },
        { label: "Aceites", value: summary.accepted, tone: "ok" as const },
        { label: "Rejeitados", value: summary.rejected, tone: "bad" as const },
        { label: "Corrigidos pelo patch", value: summary.fixedByPatch, tone: "warn" as const },
      ]
    : [];

  return (
    <main className="mx-auto w-[min(1180px,92%)] py-10">
      <header className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div>
          <a href="/" className="text-lg font-bold tracking-tight">
            Nuvio<span className="text-[#ac88ff]">Connect</span>
          </a>
          <h1 className="mt-3 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Diagnóstico de resultados
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-zinc-400">
            Avalia os candidatos com as mesmas regras do <code>/api/stremio/…/stream</code>{" "}
            (rank do episódio, filtro de 1080p e escolha do ficheiro dentro do pack) e
            compara com o comportamento anterior à correção. Cada execução fica guardada
            em PostgreSQL.
          </p>
        </div>
        <a
          href="/"
          className="rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-sm text-zinc-200 transition hover:bg-white/10"
        >
          ← Voltar ao painel
        </a>
      </header>

      <section className="rounded-2xl border border-white/10 bg-[#10101c] p-5 sm:p-6">
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto]">
          <label className="flex h-12 items-center rounded-xl border border-white/10 bg-[#090912] px-3">
            <span className="sr-only">Título</span>
            <input
              className="w-full bg-transparent text-sm text-zinc-100 outline-none"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Título pedido (ex.: Dexter: Resurrection)"
            />
          </label>
          <label className="flex h-12 items-center rounded-xl border border-white/10 bg-[#090912] px-3">
            <span className="mr-2 text-xs text-zinc-500">T</span>
            <input
              className="w-full bg-transparent text-sm text-zinc-100 outline-none"
              value={season}
              onChange={(e) => setSeason(e.target.value.replace(/\D/g, ""))}
              placeholder="2"
              inputMode="numeric"
            />
          </label>
          <label className="flex h-12 items-center rounded-xl border border-white/10 bg-[#090912] px-3">
            <span className="mr-2 text-xs text-zinc-500">E</span>
            <input
              className="w-full bg-transparent text-sm text-zinc-100 outline-none"
              value={episode}
              onChange={(e) => setEpisode(e.target.value.replace(/\D/g, ""))}
              placeholder="9"
              inputMode="numeric"
            />
          </label>
          <button
            onClick={() => void run()}
            disabled={busy || !parsed.length}
            className="h-12 rounded-xl bg-gradient-to-br from-[#8b55ff] to-[#7135ec] px-6 text-sm font-semibold text-white transition hover:brightness-110 disabled:opacity-60"
          >
            {busy ? "A avaliar…" : "Avaliar"}
          </button>
        </div>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          rows={9}
          className="mt-4 w-full resize-y rounded-xl border border-white/10 bg-[#090912] p-3 font-mono text-[12px] leading-relaxed text-zinc-200 outline-none focus:border-[#9565ed]"
        />
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-500">
          <span>
            Formato por linha: <code>FONTE | TÍTULO | SEEDS | TOTAL DE FICHEIROS | FICHEIROS (;)</code>
          </span>
          <span>{parsed.length} candidato(s) reconhecido(s)</span>
          <button
            onClick={() => setText(EXAMPLE_TEXT)}
            className="text-[#bfa1fe] underline-offset-2 hover:underline"
          >
            Repor caso Dexter S02E09
          </button>
        </div>
        {error && (
          <p className="mt-3 rounded-lg border border-rose-400/40 bg-rose-400/10 px-3 py-2 text-sm text-rose-200">
            {error}
          </p>
        )}
      </section>

      {summary && (
        <section className="mt-6 grid gap-3 sm:grid-cols-4">
          {cards.map((c) => (
            <div
              key={c.label}
              className="rounded-2xl border border-white/10 bg-[#10101c] px-4 py-3"
            >
              <div className="text-[11px] uppercase tracking-wide text-zinc-500">
                {c.label}
              </div>
              <div className="mt-1 flex items-center gap-2">
                <span className="text-2xl font-semibold text-white">{c.value}</span>
                <Pill tone={c.tone}>{c.label}</Pill>
              </div>
            </div>
          ))}
        </section>
      )}

      {summary && ordered.length > 0 && (
        <section className="mt-6 rounded-2xl border border-white/10 bg-[#10101c] p-5">
          <h2 className="text-base font-semibold text-white">
            Ordem devolvida ao Nuvio ({summary.query}
            {summary.season !== null ? ` T${summary.season}` : ""}
            {summary.episode !== null ? ` E${summary.episode}` : ""})
          </h2>
          <ol className="mt-3 space-y-2">
            {ordered.map((v) => (
              <li
                key={v.position}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-[#0b0b16] px-3 py-2 text-sm"
              >
                <span className="text-zinc-500">{v.seeds} seeds</span>
                <span className="min-w-0 flex-1 truncate text-zinc-200" title={v.title}>
                  {v.title}
                </span>
                {v.fileIdx !== undefined ? (
                  <Pill tone="ok">
                    ficheiro #{v.fileIdx} {v.fileName ?? ""}
                  </Pill>
                ) : (
                  <Pill tone="neutral">sem fileIdx (cliente escolhe)</Pill>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}

      {verdicts.length > 0 && (
        <section className="mt-6 overflow-x-auto rounded-2xl border border-white/10 bg-[#10101c]">
          <table className="w-full min-w-[880px] border-collapse text-left text-sm">
            <thead className="text-[11px] uppercase tracking-wide text-zinc-500">
              <tr className="border-b border-white/10">
                <th className="px-4 py-3">Fonte</th>
                <th className="px-4 py-3">Torrent</th>
                <th className="px-4 py-3">Rank</th>
                <th className="px-4 py-3">1080p</th>
                <th className="px-4 py-3">fileIdx</th>
                <th className="px-4 py-3">Veredicto</th>
              </tr>
            </thead>
            <tbody>
              {verdicts.map((v) => (
                <tr
                  key={v.position}
                  className={`border-b border-white/5 align-top ${
                    v.fixedByPatch ? "bg-emerald-400/[0.04]" : ""
                  }`}
                >
                  <td className="px-4 py-3 text-zinc-400">{v.source}</td>
                  <td className="max-w-[380px] px-4 py-3">
                    <div className="break-words text-zinc-200">{v.title}</div>
                    <div className="mt-1 text-[11px] text-zinc-500">{v.reason}</div>
                    {v.fixedByPatch && (
                      <div className="mt-1">
                        <Pill tone="warn">corrigido pelo patch</Pill>
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-zinc-200">{v.rankLabel}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-col gap-1">
                      <Pill tone={v.is1080 ? "ok" : "bad"}>
                        agora: {v.is1080 ? "sim" : "não"}
                      </Pill>
                      <Pill tone={v.is1080Legacy ? "neutral" : "bad"}>
                        antes: {v.is1080Legacy ? "sim" : "não"}
                      </Pill>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-col gap-1 text-[11px]">
                      {v.fileIdx !== undefined ? (
                        <Pill tone={v.fileIdxTrusted ? "ok" : "warn"}>
                          agora: #{v.fileIdx} {v.fileName ?? ""}
                        </Pill>
                      ) : (
                        <Pill tone="neutral">agora: sem índice</Pill>
                      )}
                      {v.legacyFileIdx !== undefined ? (
                        <Pill tone="bad">
                          antes: #{v.legacyFileIdx} {v.legacyFileName ?? ""}
                        </Pill>
                      ) : (
                        <Pill tone="neutral">antes: sem índice</Pill>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-col gap-1">
                      <Pill tone={v.verdict === "aceite" ? "ok" : "bad"}>
                        {v.verdict}
                      </Pill>
                      <Pill tone="neutral">antes: {v.legacyVerdict}</Pill>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="mt-8 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <article className="rounded-2xl border border-white/10 bg-[#10101c] p-5 text-sm leading-relaxed text-zinc-400">
          <h2 className="mb-3 text-base font-semibold text-white">
            O que estava errado (e o que mudou)
          </h2>
          <ol className="list-decimal space-y-2 pl-5">
            <li>
              <strong className="text-zinc-200">Filtro de 1080p rejeitava &quot;HD1080p&quot;.</strong>{" "}
              A regra exigia um separador antes de <code>1080p</code>, por isso{" "}
              <code>Dexter.Resurrection.S02E01-E09.HD1080p.WEBRip.Rus</code> e{" "}
              <code>Dexter.Resurrection.s02.HD1080p.WEBRip.Rus</code> — dois dos três
              resultados que aparecem no ext.to — eram descartados. Sobrava apenas o pack
              russo <code>…Ru.Ultradox</code>, o que explica a lista pobre no Nuvio.
              Correção em <code>src/lib/quality.ts</code>.
            </li>
            <li>
              <strong className="text-zinc-200">Excerpt parcial do btdig virava fileIdx.</strong>{" "}
              <code>1/10 ficheiros</code> não é a lista do torrent: o índice 0 da amostra
              apontava para o episódio errado. Agora o índice só é enviado quando a
              listagem está completa; caso contrário fica para a revalidação por infoHash.
              Correção em <code>src/lib/torrentfiles.ts</code> + stream route.
            </li>
            <li>
              <strong className="text-zinc-200">&quot;readme.mkv&quot; era escolhido como episódio.</strong>{" "}
              A regra do &quot;vídeo único&quot; aceitava qualquer ficheiro de vídeo
              (incluindo avisos), pelo que o registo mostrou{" "}
              <code>[btdig] S2E9 -&gt; #1 readme.mkv</code>. Nomes de aviso/sample são
              agora ignorados.
            </li>
            <li>
              <strong className="text-zinc-200">Magnet duplicado BTDig + EXT.to.</strong>{" "}
              O mesmo infoHash aparecia duas vezes (uma sem ficheiro confirmado); o item
              do BTDig é descartado quando o torrent já vem de uma fonte melhor.
            </li>
            <li>
              <strong className="text-zinc-200">Listas de ficheiros persistentes.</strong>{" "}
              As listagens completas (ext.to / .torrent por infoHash) ficam em PostgreSQL
              (tabela <code>file_index_cache</code>) e sobrevivem a reinícios; as amostras
              parciais nunca são guardadas.
            </li>
          </ol>
        </article>

        <article className="rounded-2xl border border-white/10 bg-[#10101c] p-5">
          <h2 className="mb-3 text-base font-semibold text-white">Execuções guardadas</h2>
          {!persisted && (
            <p className="mb-3 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs text-amber-200">
              Sem PostgreSQL: o diagnóstico funciona, mas não fica guardado.
            </p>
          )}
          {runs.length === 0 ? (
            <p className="text-sm text-zinc-500">Ainda sem execuções registadas.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {runs.map((r) => (
                <li
                  key={r.id}
                  className="rounded-xl border border-white/10 bg-[#0b0b16] px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-zinc-200">{r.query}</span>
                    <span className="whitespace-nowrap font-mono text-[11px] text-zinc-500">
                      {r.season !== null ? `S${r.season}` : ""}
                      {r.episode !== null ? `E${r.episode}` : ""}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <Pill tone="ok">{r.accepted} aceites</Pill>
                    <Pill tone="bad">{r.rejected} rejeitados</Pill>
                    {r.fixedByPatch > 0 && (
                      <Pill tone="warn">{r.fixedByPatch} corrigidos</Pill>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </article>
      </section>
    </main>
  );
}
