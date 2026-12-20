import * as cheerio from "cheerio";

// ─── BTDig (btdig.com) — motor de busca DHT ──────────────────────────────────
// Usado como fallback quando o RuTracker + EXT.to devolvem poucos resultados
// e como catálogo de pesquisa livre ("BTDig — pesquisa livre").
//
// Estratégia para contornar o rate-limit (429 "Too Many Requests") do btdig:
// 1. fetch direto em vários subdomínios (cada um tem seu próprio rate-limit);
// 2. se todos falharem, browser persistente do addon (1 tab, 1 de cada vez).
// Nunca lança — devolve [] em caso de erro.

const BTDIG_HOSTS = [
  "https://btdig.com",
  "https://zh.btdig.com",
  "https://es.btdig.com",
  "https://pt.btdig.com",
  "https://ru.btdig.com",
];

/**
 * User-Agent do fetch.
 *
 * IMPORTANTE: o btdig bloqueia com 429 (página de CAPTCHA "One more step")
 * os User-Agents consideredos desatualizados. Testado em 2026-10: com
 * Chrome/126, 131, 135 e 138 a resposta é SEMPRE 429 + reCAPTCHA; com
 * Chrome/140+ devolve 200 com os resultados. Por isso o UA tem de ser
 * recente — se voltar a falhar, atualizar a versão do Chrome aqui.
 */
const BTDIG_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

/** Headers completos de navegação — o btdig recusa pedidos sem Accept/Sec-Fetch. */
const BTDIG_HEADERS: Record<string, string> = {
  "User-Agent": BTDIG_UA,
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Upgrade-Insecure-Requests": "1",
};

/**
 * Marcadores de páginas de BLOQUEIO do btdig (CAPTCHA / rate-limit).
 * Uma página com estes marcadores NÃO é uma página de resultados.
 */
const BTDIG_BLOCK_MARKERS = [
  "_incapsula_",
  "recaptcha",
  "One more step",
  "Too Many Requests",
  "too many requests",
];

/**
 * Indica se o HTML é uma PÁGINA DE RESULTADOS válida do btdig.
 *
 * ATENÇÃO: uma página válida com 0 resultados NÃO contém `one_result`
 * (os blocos de resultado só existem quando há hits). O que identifica a
 * página é o formulário de pesquisa (`id="q"`) e o contador de resultados.
 * Sem esta distinção, uma pesquisa válida sem hits era tratada como
 * "host bloqueado" e o addon devolvia [] em silêncio.
 */
export function btdigIsResultPage(html: string | null | undefined): boolean {
  if (!html) return false;
  if (BTDIG_BLOCK_MARKERS.some((m) => html.includes(m))) return false;
  return html.includes('id="q"') || html.includes("one_result");
}

/**
 * Nº de resultados indicado pelo contador do btdig ("91242 개의 결과가
 * 있습니다" / "91242 个结果" / "91242 resultados encontrados" / ...).
 * O número vem sempre antes do texto, por isso o regex é independente do
 * idioma. Sem contador, usa o nº de blocos `one_result` encontrados.
 */
export function btdigResultCount(html: string): number {
  const m = html.match(/padding:2px 10px">(\d+)/);
  if (m) return parseInt(m[1], 10);
  return (html.match(/one_result/g) ?? []).length;
}

/** Normaliza a query para o btdig: sem acentos nem pontuação. */
export function normalizeBtdigQuery(q: string): string {
  return q
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Opções de pesquisa BTDig. `order`: 0 relevância, 2 data, 3 tamanho, 4 ficheiros. */
export interface BtdigSearchOpts {
  max?: number;
  pages?: number;
  order?: 0 | 2 | 3 | 4;
  /** Pesquisa exata: envolve a query em aspas ("termo termo"). Por omissão off. */
  phrase?: boolean;
  viaBrowser?: (
    q: string,
    order: number,
    phrase: boolean,
  ) => Promise<string | null>;
}

/** Constrói o URL de pesquisa num host dado (query normalizada, `+` em vez de `%20`). */
function btdigUrl(
  host: string,
  q: string,
  page: number,
  order: number,
  phrase: boolean,
): string {
  const full = phrase ? `"${q}"` : q;
  return `${host}/search?q=${encodeURIComponent(full).replace(/%20/g, "+")}&p=${page}&order=${order}`;
}

let btdigPage: import("playwright-core").Page | null = null;
let btdigBusy: Promise<void> | null = null;

/**
 * Contexto persistente do Chrome **só para o BTDig**, independente do do
 * RuTracker: assim a sessão/cookies do RuTracker não se misturam com as
 * visitas ao btdig, e um CAPTCHA do btdig não interfere com o login.
 */
async function launchBtdigContext(): Promise<
  import("playwright-core").BrowserContext
> {
  const { chromium } = await import("playwright-core");
  const os = await import("os");
  const path = await import("path");
  const PROFILE_DIR =
    process.env.BTDIG_PROFILE_DIR ||
    path.join(os.homedir(), ".btdig-addon", "chrome-profile");
  const opts = {
    headless: process.platform !== "win32" && !process.env.DISPLAY,
    viewport: null,
    ignoreDefaultArgs: ["--enable-automation"],
    args: [
      "--disable-blink-features=AutomationControlled",
      "--start-maximized",
    ],
  };
  try {
    return await chromium.launchPersistentContext(PROFILE_DIR, {
      ...opts,
      channel: "chrome",
    });
  } catch {
    return await chromium.launchPersistentContext(PROFILE_DIR, opts);
  }
}

let btdigCtx: import("playwright-core").BrowserContext | null = null;
let btdigCtxPromise: Promise<import("playwright-core").BrowserContext> | null =
  null;

async function getBtdigContext(): Promise<
  import("playwright-core").BrowserContext
> {
  if (btdigCtx) {
    const b = btdigCtx.browser();
    if (b && b.isConnected()) return btdigCtx;
    btdigCtx = null;
    btdigCtxPromise = null;
  }
  if (btdigCtxPromise) {
    try {
      return await btdigCtxPromise;
    } catch {
      btdigCtxPromise = null;
    }
  }
  btdigCtxPromise = launchBtdigContext().then((ctx) => {
    btdigCtx = ctx;
    return ctx;
  });
  return btdigCtxPromise;
}

/**
 * Abre a pesquisa BTDig no browser partilhado do addon (1 de cada vez, 1 tab
 * reutilizada). Tenta vários subdomínios se um der 429. Devolve o HTML ou null.
 */
export async function btdigViaBrowser(
  queryRaw: string,
  order = 0,
  phrase = false,
): Promise<string | null> {
  const q = normalizeBtdigQuery(queryRaw) || queryRaw;
  while (btdigBusy) {
    try {
      await btdigBusy;
    } catch {
      /* ignorar */
    }
  }
  let release!: () => void;
  btdigBusy = new Promise<void>((resolve) => {
    release = () => {
      btdigBusy = null;
      resolve();
    };
  });
  const t0 = Date.now();
  try {
    const ctx = await getBtdigContext();
    if (!btdigPage || btdigPage.isClosed()) {
      btdigPage = await ctx.newPage();
    }
    for (const host of BTDIG_HOSTS) {
      if (Date.now() - t0 > 5000) break;
      const url = btdigUrl(host, q, 0, order, phrase);
      try {
        await btdigPage.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: 2700,
        });
        await btdigPage
          .waitForSelector("div.one_result", { timeout: 2700 })
          .catch(() => {});
        const html = await btdigPage.content().catch(() => null);
        // Uma página válida com 0 resultados NÃO tem `one_result` — é
        // identificada pelo formulário `id="q"`. Só páginas de bloqueio
        // (CAPTCHA / rate-limit) são descartadas.
        const blocked =
          !btdigIsResultPage(html) ||
          /too many requests/i.test(await btdigPage.title().catch(() => ""));
        console.log(
          `[btdig] browser host=${host} q="${q}" ${Date.now() - t0}ms ${
            blocked
              ? "BLOQUEADO"
              : `one_result~${html ? (html.match(/one_result/g) ?? []).length : 0}`
          }`,
        );
        if (!blocked && html) return html;
      } catch (e) {
        console.error(`btdig viaBrowser host=${host} error:`, e);
      }
    }
    return null;
  } catch (e) {
    console.error("btdig viaBrowser error:", e);
    return null;
  } finally {
    release();
  }
}

function parseSizeBytes(raw: string): number {
  const m = raw.trim().match(/([\d.,]+)\s*([KMGTPE]?i?B)/i);
  if (!m) return 0;
  const num = parseFloat(m[1].replace(",", "."));
  if (!Number.isFinite(num)) return 0;
  const unit = m[2].toUpperCase().replace("IB", "B");
  const mult: Record<string, number> = {
    B: 1,
    KB: 1e3,
    MB: 1e6,
    GB: 1e9,
    TB: 1e12,
    PB: 1e15,
    EB: 1e18,
  };
  return num * (mult[unit] ?? 1);
}

function extractInfoHash(magnet: string): string {
  const m = magnet.match(/btih:([a-zA-Z0-9]{32,40})/);
  if (!m) return "";
  let h = m[1];
  if (h.length === 32) h = base32ToHex(h).slice(0, 40);
  return /^[0-9a-f]{40}$/i.test(h) ? h.toLowerCase() : "";
}

/** Descodifica base32 (RFC 4648) para hex — os magnets DHT usam-na nos btih. */
function base32ToHex(input: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const ch of input.toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) return "";
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out += ((value >>> (bits - 8)) & 255).toString(16).padStart(2, "0");
      bits -= 8;
    }
  }
  return out.slice(0, 40);
}

export interface BtdigTorrent {
  id: string;
  title: string;
  size: string;
  sizeBytes: number;
  seeds: number;
  magnet: string;
  path?: string;
  /**
   * Ficheiros vistos no "excerpt" da página de resultados. ATENÇÃO: o btdig
   * mostra apenas uma AMOSTRA (tipicamente 3-5) de um torrent que pode ter
   * centenas de ficheiros — logo o índice aqui NÃO é o índice real no
   * torrent. Ver `filesTotal`.
   */
  files?: string[];
  /** Nº total de ficheiros do torrent (campo "torrent_files" do btdig). */
  filesTotal?: number;
}

/**
 * Pesquisa torrents no btdig.com. Devolve no máximo `max` resultados com
 * magnet direto. Nunca lança — devolve [] em caso de erro.
 * 1. fetch direto rodando por subdomínios (contorna 429 por host);
 * 2. browser partilhado (1 tab, 1 de cada vez) se todos falharem.
 * Cache 10 min para não martelar o btdig.
 */
export async function searchBtdig(
  query: string,
  opts: BtdigSearchOpts = {},
): Promise<BtdigTorrent[]> {
  const q = normalizeBtdigQuery(query) || query;
  const max = opts.max ?? 10;
  const pages = Math.max(1, Math.min(opts.pages ?? 1, 2));
  const order = opts.order ?? 0;
  const phrase = opts.phrase ?? false;
  const viaBrowser = opts.viaBrowser;

  const g = globalThis as typeof globalThis & {
    __btdigCache?: Map<string, { at: number; data: BtdigTorrent[] }>;
  };
  if (!g.__btdigCache) g.__btdigCache = new Map();
  const cacheKey = `${q}|${pages}|${max}|${order}|${phrase ? 1 : 0}`;
  const cached = g.__btdigCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) {
    console.log(`[btdig] cache q="${q}" ${cached.data.length}`);
    return cached.data;
  }

  const out: BtdigTorrent[] = [];
  const waits = [0];
  const deadline = Date.now() + 7000;

  /** Busca uma página de resultados (página `p`) num host que responda. */
  async function fetchPage(
    p: number,
    usePhrase: boolean,
  ): Promise<{ html: string; host: string } | null> {
    for (const host of BTDIG_HOSTS) {
      if (Date.now() >= deadline) return null;
      const url = btdigUrl(host, q, p, order, usePhrase);
      for (let attempt = 0; attempt < waits.length; attempt++) {
        if (waits[attempt])
          await new Promise((r) => setTimeout(r, waits[attempt]));
        try {
          const res = await fetch(url, {
            headers: BTDIG_HEADERS,
            redirect: "follow",
            signal: AbortSignal.timeout(2300),
          });
          if (res.status === 429) continue;
          if (!res.ok) break;
          const text = await res.text();
          // Página de CAPTCHA ("One more step") / rate-limit — não é resultado.
          // NOTA: uma página válida com 0 resultados NÃO tem `one_result`;
          // é identificada pelo formulário `id="q"`. Ver btdigIsResultPage.
          if (!btdigIsResultPage(text)) {
            if (attempt === waits.length - 1) break;
            continue;
          }
          return { html: text, host };
        } catch {
          /* próximo */
        }
      }
    }
    return null;
  }

  /** Corre a recolha de resultados para um modo de pesquisa (frase/simples). */
  async function collect(usePhrase: boolean): Promise<void> {
    for (let p = 0; p < pages && out.length < max; p++) {
      let html: string | null = null;
      let usedHost = "";

      const fetched = await fetchPage(p, usePhrase);
      if (fetched) {
        html = fetched.html;
        usedHost = fetched.host;
      }

      if (!html && viaBrowser && Date.now() < deadline) {
        try {
          html = await viaBrowser(q, order, usePhrase);
          usedHost = "browser";
        } catch (e) {
          console.error("btdig viaBrowser error:", e);
        }
        // Uma página válida com 0 resultados é aceite (formulário `id="q"`);
        // só páginas de bloqueio/CAPTCHA são descartadas.
        if (html && !btdigIsResultPage(html)) html = null;
      }

      if (!html) {
        console.log(
          `[btdig] q="${q}" p=${p} sem resultados (todos os hosts bloqueados ou indisponíveis)`,
        );
        break;
      }

      const $ = cheerio.load(html);
      const results = $("div.one_result");
      const total = btdigResultCount(html);
      console.log(
        `[btdig] host=${usedHost || "?"} q="${q}" p=${p} frase=${usePhrase ? 1 : 0} total=${total} extraídos=${results.length} (acumulados=${out.length})`,
      );
      if (!results.length) break;

      results.each((_, el) => {
        if (out.length >= max) return false;
        const $r = $(el);
        const link = $r.find("div.torrent_name a").first();
        const title = link.text().trim();
        const magnet =
          $r.find("div.torrent_magnet a").first().attr("href") ?? "";
        if (!title || !magnet.startsWith("magnet:")) return;
        const size = ($r.find("span.torrent_size").first().text() || "")
          .replace(/\s+/g, " ")
          .trim();
        // Lista de ficheiros mostrada no "excerpt" da página de resultados.
        // O btdig mostra só uma AMOSTRA (3-5) de um torrent que pode ter
        // centenas de ficheiros, por isso o índice aqui não é o índice real
        // no torrent — ver `filesTotal` e o tratamento no stream route.
        const files: string[] = [];
        $r.find(
          "div.torrent_excerpt div.fa-file-video-o, div.torrent_excerpt div.fa-file-o",
        ).each((_, f) => {
          const name = $(f).text().replace(/\s+/g, " ").trim();
          if (name) files.push(name);
        });
        const filesTotal = parseInt(
          ($r.find("span.torrent_files").first().text() || "").replace(
            /\D/g,
            "",
          ),
          10,
        );
        out.push({
          id: extractInfoHash(magnet),
          title,
          size: size || "—",
          sizeBytes: parseSizeBytes(size),
          seeds: 0,
          magnet,
          path: link.attr("href") ?? undefined,
          ...(files.length ? { files } : {}),
          ...(Number.isFinite(filesTotal) ? { filesTotal } : {}),
        });
        return undefined;
      });
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  try {
    // 1) modo pedido (por omissão, frase exata)
    await collect(phrase);
    // 2) fallback: se a frase exata não devolveu nada, tenta a pesquisa
    //    simples (termos independentes). O btdig trata as aspas como
    //    correspondência literal da frase inteira — muitas queries
    //    legítimas (ex.: "omegle panda") ficam a 0 resultados em frase
    //    exata mas têm dezenas de hits em modo simples.
    if (out.length === 0 && phrase) {
      console.log(
        `[btdig] q="${q}" frase exata sem hits — a tentar pesquisa simples`,
      );
      await collect(false);
    }
  } catch (e) {
    console.error("btdig search error:", e);
  }

  const sliced = out.slice(0, max);
  if (sliced.length > 0) {
    g.__btdigCache!.set(cacheKey, { at: Date.now(), data: sliced });
  } else {
    console.log(`[btdig] q="${q}" 0 resultados (não cacheado)`);
  }
  console.log(`[btdig] q="${q}" FINAL ${sliced.length} resultados`);
  return sliced;
}
