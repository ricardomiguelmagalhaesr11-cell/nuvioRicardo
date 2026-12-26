import { is1080, bySeeds, isWweQuality } from "@/lib/quality";
import { allowed, catalogBit, decodeConfig as verify } from "@/lib/access";
import { NextRequest, NextResponse } from "next/server";
import { decodeConfig, baseUrl } from "@/lib/manifest";
import { login, search } from "@/lib/rutracker";
import { searchCatalog } from "@/lib/extto";
import { searchBtdig } from "@/lib/btdig";
import { searchNyaa, getNyaaById } from "@/lib/nyaa";
import { makeNyaaId } from "@/lib/nyaaid";
import { makeExtTopicId } from "@/lib/exttoid";
import { extractInfoHash } from "@/lib/rutracker";
import { withTimeout } from "@/lib/timeout";
import {
  getIMDBInfo,
  suggestByTitle,
  extractTitleDate,
  isWrestlingPack,
} from "@/lib/imdb";
import {
  dateVariants,
  parseRequestDate,
  pickLatestDate,
  withDate,
} from "@/lib/wwequery";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Content-Type": "application/json",
};
const WWE_FORUMS = ["343", "845"]; // 343: Professional Wrestling, 845: Рестлинг

/** Data (ISO) do evento WWE mais recente no RuTracker. */
async function latestWweDate(): Promise<string | null> {
  const rows = await search("wwe", {
    only1080: false,
    forumIds: WWE_FORUMS,
    newestFirst: true,
    pages: 2,
    limit: 100,
  }).catch(() => []);
  const today = new Date().toISOString().slice(0, 10);
  return pickLatestDate(
    rows
      .filter((r) => !isWrestlingPack(r.title))
      .map((r) => extractTitleDate(r.title)),
    today,
  );
}

export const OPTIONS = () =>
  new NextResponse(null, { status: 204, headers: CORS });

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function parseExtra(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.replace(/\.json$/, "").matchAll(/([^=&\s]+)=([^&]*)/g)) {
    out[safeDecode(m[1])] = safeDecode(m[2]);
  }
  return out;
}

export async function GET(
  req: NextRequest,
  {
    params,
  }: {
    params: Promise<{
      config: string;
      type: string;
      id: string;
      extra: string;
    }>;
  },
) {
  const { config, type, id, extra: extraStr } = await params;
  const mask = verify(config)?.mask || 0;
  if (!(mask & catalogBit(id)) || extraStr.length > 512)
    return NextResponse.json({ metas: [] }, { headers: CORS });
  const q = parseExtra(extraStr)["search"];
  if (!q) return NextResponse.json({ metas: [] }, { headers: CORS });

  // Pesquisa por título: para séries, resolver primeiro o nome no IMDb e
  // pesquisar também pelos títulos canónico/original. Mantém a pesquisa
  // literal como fallback para não perder títulos não indexados no IMDb.
  let searchQueries = [q];
  if (type === "series" && !/^tt\d{5,12}$/i.test(q)) {
    try {
      const matches = await suggestByTitle(q, "series");
      const best = matches[0];
      if (best) {
        const info = await getIMDBInfo(best.imdbId, "series");
        if (info) {
          searchQueries = [...new Set([
            info.title,
            info.originalTitle || "",
            q,
          ].map((s) => s.trim()).filter(Boolean))];
        }
      }
    } catch {
      // A pesquisa literal continua disponível se o IMDb estiver indisponível.
    }
  }

  const wweCatalog = id === "wwe" || id === "wwe-ext";
  const base = baseUrl(req);
  const b64url = (s: string) => Buffer.from(s, "utf-8").toString("base64url");
  const seen = new Set<string>();
  const counts = new Map<unknown, number>();
  const metas: Record<string, unknown>[] = [];
  const push = (t: {
    id: string;
    title: string;
    seeds: number;
    size: string;
    source: string;
    prefix?: string;
  }) => {
    // Catálogos WWE: 1080p ou sem resolução indicada (ex.: WEBRip).
    if (!(wweCatalog ? isWweQuality(t.title) : is1080(t.title))) return;
    if (seen.has(`${t.source}:${t.id}`)) return;
    seen.add(`${t.source}:${t.id}`);
    const srcName =
      t.source === "rt"
        ? "RuTracker"
        : t.source === "ex"
          ? "EXT.to"
          : t.source === "bt"
            ? "BTDig"
            : t.source === "ny"
              ? "Nyaa"
              : "desconhecido";
    const prefix =
      t.prefix ??
      (t.source === "rt"
        ? "wwe-rt-"
        : t.source === "bt"
          ? "bt-"
          : t.source === "ny"
            ? "ny-"
            : "wwe-ex-");
    counts.set(`${prefix}${t.id}`, t.seeds);
    metas.push({
      id: `${prefix}${t.id}`,
      type,
      name: t.title,
      poster: `${base}/logo.svg`,
      description: `${t.title}\n[${srcName}] Seeds: ${t.seeds} | Tamanho: ${t.size}`,
      releaseInfo:
        t.title.match(/\d{2}\.\d{2}\.\d{4}|\d{4}\.\d{2}\.\d{2}/)?.[0] ?? "",
    });
  };

  const bySeedsDesc = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    bySeeds({seeds: counts.get(a.id) ?? 0}, {seeds: counts.get(b.id) ?? 0});

  if (id === "nyaa") {
    try {
      const isViewLink = /(?:nyaa\.si\/view\/|\/view\/)\d+/i.test(q);
      const items = isViewLink
        ? [await getNyaaById(q)].filter((x): x is NonNullable<typeof x> => !!x)
        : await searchNyaa(q, { max: 40, category: "1_0", sort: "seeders" });
      for (const t of items) {
        push({
          id: makeNyaaId(t),
          title: t.title,
          seeds: t.seeds,
          size: t.size,
          source: "ny",
          prefix: "",
        });
        if (metas.length >= 40) break;
      }
      metas.sort(bySeedsDesc);
      return NextResponse.json(
        { metas: metas.slice(0, 40) },
        { headers: CORS },
      );
    } catch {
      return NextResponse.json({ metas: [] }, { headers: CORS });
    }
  }

  if (id === "ext") {
    try {
      for (const query of searchQueries) {
        const ext = await withTimeout(
          searchCatalog(query, { max: 40, pages: 2 }),
          25000,
        );
        for (const torrent of ext ?? []) {
          const title = torrent.title ?? "";
          if (!torrent.id || !title) continue;
          push({
            id: makeExtTopicId({ extId: torrent.id, title, prefix: "ex-" }),
            title,
            seeds: torrent.seeds,
            size: torrent.size,
            source: "ex",
            prefix: "",
          });
          if (metas.length >= 40) break;
        }
        if (metas.length >= 40) break;
      }
      metas.sort(bySeedsDesc);
      return NextResponse.json(
        { metas: metas.slice(0, 40) },
        { headers: CORS },
      );
    } catch {
      return NextResponse.json({ metas: [] }, { headers: CORS });
    }
  }

  // ─── WWE / BTDig ──────────────────────────────────────────────────────────
  // "wwe 25 12 26" → pesquisa por data no RuTracker (f=343/845) e no EXT.to.
  // "wwe" sozinho  → evento mais recente (data mais alta no RuTracker).
  if (
    id === "btdig" ||
    ((id === "wwe" || id === "wwe-ext") && type === "movie")
  ) {
    const wwe = id === "wwe" || id === "wwe-ext";
    const dated = wwe && parseRequestDate(q) !== null;
    if (wwe && !dated && !/\bwwe\b/i.test(q))
      return NextResponse.json({ metas: [] }, { headers: CORS });

    let cfg: ReturnType<typeof decodeConfig> = null;
    if (wwe) {
      cfg = decodeConfig(config);
      if (!cfg) return NextResponse.json({ metas: [] }, { headers: CORS });
    }
    try {
      // RuTracker: pesquisa "wwe" e, sem data, descoberta do último evento.
      // Pesquisas separadas: "wwe" só RuTracker, "wwe-ext" só EXT.to.
      // Sem data, o RuTracker é sempre consultado para achar o último evento.
      const useRT = id === "wwe";
      if (useRT || (wwe && !dated))
        await login(cfg!.username, cfg!.password);

      let wweQuery = q;
      if (wwe && !dated) {
        const latest = await withTimeout(latestWweDate(), 8000);
        if (!latest) return NextResponse.json({ metas: [] }, { headers: CORS });
        wweQuery = withDate(q, latest);
      }

      if (wwe) {
        const tasks: Promise<void>[] = [];
        if (useRT) {
          tasks.push(
            (async () => {
              for (const qv of dateVariants(wweQuery)) {
                const results = await search(qv, {
                  only1080: false,
                  forumIds: WWE_FORUMS,
                  newestFirst: true,
                });
                for (const t of results) push({ ...t, source: "rt" });
                if (metas.length >= 30) break;
              }
            })().catch(() => {}),
          );
        }
        // "wwe-ext" pesquisa só no EXT.to.
        if (id === "wwe-ext") {
          tasks.push(
            (async () => {
              for (const qv of dateVariants(wweQuery)) {
                const ext = await searchCatalog(qv, { max: 25, pages: 1 });
                for (const torrent of ext ?? []) {
                  const title = torrent.title ?? "";
                  if (!torrent.id || !title) continue;
                  push({
                    id: makeExtTopicId({
                      extId: torrent.id,
                      title,
                      prefix: "wwe-ex-",
                    }),
                    title,
                    seeds: torrent.seeds,
                    size: torrent.size,
                    source: "ex",
                    prefix: "",
                  });
                }
                if (metas.length >= 30) break;
              }
            })().catch(() => {}),
          );
        }
        await withTimeout(Promise.all(tasks), 15000);

        if (id === "wwe" && !metas.length) {
          const bt = await searchBtdig(wweQuery, {
            max: 20,
            pages: 1,
            order: 2,
            phrase: false,
          }).catch(() => []);
          for (const t of bt) {
            const hash = t.id || extractInfoHash(t.magnet);
            if (!hash) continue;
            push({
              id: `${hash}-${b64url(t.title)}`,
              title: t.title,
              seeds: 0,
              size: t.size,
              source: "bt",
            });
            if (metas.length >= 30) break;
          }
        }
      } else {
        // btdig (pesquisa livre)
        const bt = await searchBtdig(q, {
          max: 20,
          pages: 2,
          order: 2,
          phrase: true,
        });
        for (const t of bt) {
          const hash = t.id || extractInfoHash(t.magnet);
          if (!hash) continue;
          push({
            id: `${hash}-${b64url(t.title)}`,
            title: t.title,
            seeds: 0,
            size: t.size,
            source: "bt",
          });
          if (metas.length >= 30) break;
        }
      }

      metas.sort(bySeedsDesc);
      return NextResponse.json(
        { metas: metas.slice(0, 40) },
        { headers: CORS },
      );
    } catch {
      return NextResponse.json({ metas: [] }, { headers: CORS });
    }
  }

  if (id === "rutracker-search") {
    const cfg = decodeConfig(config);
    if (!cfg) return NextResponse.json({ metas: [] }, { headers: CORS });
    try {
      const rt = await withTimeout(
        (async () =>
          (await login(cfg.username, cfg.password))
            ? search(q, { only1080: true, newestFirst: false, pages: 2, limit: 100 })
            : [])().catch(() => []),
        7000,
      );
      if (rt && rt.length) {
        for (const t of rt) {
          push({
            id: t.id,
            title: t.title,
            seeds: t.seeds,
            size: t.size,
            source: "rt",
            prefix: "rt-",
          });
          if (metas.length >= 50) break;
        }
        metas.sort(bySeedsDesc);
        return NextResponse.json(
          { metas: metas.slice(0, 50) },
          { headers: CORS },
        );
      }

      return NextResponse.json({ metas: [] }, { headers: CORS });
    } catch {
      return NextResponse.json({ metas: [] }, { headers: CORS });
    }
  }

  return NextResponse.json({ metas: [] }, { headers: CORS });
}
