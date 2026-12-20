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
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Content-Type": "application/json",
};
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

  const base = baseUrl(req);
  const b64url = (s: string) => Buffer.from(s, "utf-8").toString("base64url");
  const seen = new Set<string>();
  const metas: Record<string, unknown>[] = [];
  const push = (t: {
    id: string;
    title: string;
    seeds: number;
    size: string;
    source: string;
    prefix?: string;
  }) => {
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

  const seedsOfMeta = (m: Record<string, unknown>) => {
    const s = String(m.description ?? "").match(/Seeds:\s*(-?\d+)/i);
    return s ? parseInt(s[1], 10) : 0;
  };
  const bySeedsDesc = (
    a: Record<string, unknown>,
    b: Record<string, unknown>,
  ) => seedsOfMeta(b) - seedsOfMeta(a);

  function dateVariants(q: string): string[] {
    const out = new Set<string>([q]);
    const m = q.match(/(\d{2,4})[.\-/](\d{1,2})[.\-/](\d{2,4})/);
    if (m) {
      const a = m[1],
        b = m[2].padStart(2, "0"),
        c = m[3].padStart(2, "0");
      const isYMD = a.length === 4;
      const y = isYMD ? a : c,
        dd = isYMD ? c : a,
        mm = b;
      for (const sep of [".", "-"]) {
        out.add(q.replace(m[0], `${y}${sep}${mm}${sep}${dd}`));
        out.add(q.replace(m[0], `${dd}${sep}${mm}${sep}${y}`));
      }
      out.add(`${y}.${mm}.${dd}`);
    }
    return [...out];
  }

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
      const ext = await withTimeout(
        searchCatalog(q, { max: 40, pages: 2 }),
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
      metas.sort(bySeedsDesc);
      return NextResponse.json(
        { metas: metas.slice(0, 40) },
        { headers: CORS },
      );
    } catch {
      return NextResponse.json({ metas: [] }, { headers: CORS });
    }
  }

  if (
    id === "btdig" ||
    ((id === "wwe" || id === "wwe-ext") && type === "movie")
  ) {
    if ((id === "wwe" || id === "wwe-ext") && !/\d{1,4}[.\-/]\d{1,2}/.test(q)) {
      return NextResponse.json({ metas: [] }, { headers: CORS });
    }
    const needsRuTracker = id === "wwe";
    let cfg: ReturnType<typeof decodeConfig> = null;
    if (needsRuTracker) {
      cfg = decodeConfig(config);
      if (!cfg) return NextResponse.json({ metas: [] }, { headers: CORS });
    }
    try {
      if (needsRuTracker) await login(cfg!.username, cfg!.password);

      if (id === "wwe") {
        const work = (async () => {
          for (const qv of dateVariants(q)) {
            const results = await search(qv, {
              forumIds: ["343", "845"],
              newestFirst: true,
            });
            for (const t of results) push({ ...t, source: "rt" });
            if (metas.length >= 30) break;
          }
        })().catch(() => {});
        await withTimeout(work, 12000);
        if (!metas.length) {
          const bt = await searchBtdig(q, {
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
      }

      if (id === "wwe-ext") {
        for (const qv of dateVariants(q)) {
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
      }

      if (id === "btdig") {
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

      const parseDate = (s: unknown) => {
        const m =
          typeof s === "string"
            ? s.match(/(\d{2,4})[.\-/](\d{1,2})[.\-/](\d{2,4})/)
            : null;
        if (!m) return 0;
        const isYMD = m[1].length === 4;
        const y = isYMD ? +m[1] : +m[3];
        const d = isYMD ? +m[3] : +m[1];
        const mo = +m[2];
        return Date.UTC(y, mo - 1, d);
      };
      metas.sort((a, b) => {
        const d = parseDate(b.releaseInfo) - parseDate(a.releaseInfo);
        return d !== 0 ? d : seedsOfMeta(b) - seedsOfMeta(a);
      });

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
            ? search(q, { newestFirst: false, pages: 2, limit: 100 })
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
