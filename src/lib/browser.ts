import { chromium, type BrowserContext, type Page } from "playwright-core";
import * as os from "os";
import * as path from "path";
import { injectSession, loadSession, saveSession } from "./session";

export const RUTRACKER_BASE = "https://rutracker.org/forum";

// Perfil persistente do Chrome: cookies (incl. cf_clearance e sessão) ficam
// gravados em disco entre reinícios do servidor.
const PROFILE_DIR =
  process.env.RUTRACKER_PROFILE_DIR ||
  path.join(os.homedir(), ".rutracker-addon", "chrome-profile");

const g = globalThis as typeof globalThis & {
  __rtCtx?: BrowserContext;
  __rtCtxPromise?: Promise<BrowserContext>;
};

let loggedIn = false;
let loginExpiry = 0;
const SESSION_TTL = 25 * 60 * 1000;
let loginFailUntil = 0;
const LOGIN_RETRY_MS = 5 * 60 * 1000;

async function launchContext(): Promise<BrowserContext> {
  // Usa o Google Chrome instalado no PC (channel "chrome"); se não existir,
  // usa o Chromium do Playwright como alternativa.
  // ignoreDefaultArgs/--disable-blink-features escondem o modo automatizado
  // (navigator.webdriver=false) sem os quais o Cloudflare nunca valida o
  // Turnstile — fica sempre a "pensar" e repõe a caixa.
  const opts = {
    headless: process.platform !== "win32" && !process.env.DISPLAY,
    viewport: null,
    ignoreDefaultArgs: ["--enable-automation"],
    args: [
      "--disable-blink-features=AutomationControlled",
      "--start-maximized",
    ],
  };
  let ctx: BrowserContext;
  try {
    ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
      ...opts,
      channel: "chrome",
    });
  } catch {
    ctx = await chromium.launchPersistentContext(PROFILE_DIR, opts);
  }
  await injectSession(ctx).catch(() => {});
  return ctx;
}

export async function getContext(): Promise<BrowserContext> {
  if (g.__rtCtx) {
    const b = g.__rtCtx.browser();
    if (b && b.isConnected()) return g.__rtCtx;
    // contexto/browser fechado (ex.: utilizador fechou a janela) — recomeçar
    g.__rtCtx = undefined;
    g.__rtCtxPromise = undefined;
  }
  if (g.__rtCtxPromise) {
    try {
      return await g.__rtCtxPromise;
    } catch {
      g.__rtCtxPromise = undefined;
    }
  }
  g.__rtCtxPromise = launchContext().then((ctx) => {
    g.__rtCtx = ctx;
    return ctx;
  });
  return g.__rtCtxPromise;
}

/**
 * Reinjeta as cookies de sessão guardadas (a persistência do perfil não
 * mantém cookies adicionadas por addCookies, por isso fazemos a cada pedido).
 */
async function ensureSession(ctx: BrowserContext): Promise<void> {
  const session = loadSession();
  if (!session.length) return;
  await injectSession(ctx);
}

async function challenged(page: Page): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      const t = document.title || "";
      const body = document.body?.innerText ?? "";
      if (
        /just a moment|um momento|один момент|attention required|checking your browser|проверка браузера|executando verifica/i.test(
          t,
        )
      )
        return true;
      if (
        /Один момент|Just a moment|Um momento|Verify you are human|Verifying you are human|Checking your browser|Подтвердите, что запросы отправлены вами|verificação de segurança|executando verificação de segurança/i.test(
          body.slice(0, 2000),
        )
      )
        return true;
      return Boolean(
        document.querySelector(
          '[id^="cf-chl-widget"], .cf-turnstile, #challenge-form, #challenge-running, #challenge-stage, #cf-please-wait, #challenge-error-text, iframe[src*="challenges.cloudflare.com"]',
        ),
      );
    });
  } catch {
    return false;
  }
}

/**
 * Espera o desafio Cloudflare resolver (auto no browser real; se necessário o
 * utilizador clica no Turnstile na janela visível). Devolve true quando pronto.
 */
async function waitReady(page: Page, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (!(await challenged(page))) return true;
    await page.waitForTimeout(1500);
  }
  return !(await challenged(page));
}

const CF_COOKIE_RE = /^(cf_clearance|__cf_bm|__cfruid|cf_chl_|__cf_chl_)/i;

/**
 * Lê as cookies do contexto para uma URL REAL do fórum.
 *
 * Importante: o RuTracker define bb_session/bb_t com `path=/forum/`. Se
 * pedirmos as cookies de `https://rutracker.org` (path `/`) o Playwright só
 * devolve as de path `/` (cf_clearance) e NUNCA vê a sessão — era isto que
 * fazia o addon dizer "login form não encontrado" mesmo com o login feito.
 */
function contextCookies(ctx: BrowserContext) {
  return ctx.cookies(`${RUTRACKER_BASE.replace(/\/+$/, "")}/index.php`);
}

/**
 * Remove cookies do Cloudflare presas no contexto (ex.: cf_clearance antiga
 * guardada no perfil — está presa ao IP+UA e quando expira provoca um loop de
 * desafios que nunca resolve). Depois disto o CF emite uma nova.
 */
async function purgeCloudflareCookies(ctx: BrowserContext): Promise<void> {
  const cookies = await contextCookies(ctx);
  for (const c of cookies.filter((c) => CF_COOKIE_RE.test(c.name))) {
    await ctx.clearCookies({ name: c.name, domain: c.domain }).catch(() => {});
  }
}

/** Guarda as cookies atuais do contexto (mantém a sessão fresca no ficheiro). */
async function harvestCookies(ctx: BrowserContext): Promise<void> {
  try {
    const cookies = await contextCookies(ctx);
    if (!cookies.some((c) => c.name === "bb_session" || c.name === "bb_data"))
      return;
    saveSession(
      cookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        httpOnly: c.httpOnly,
        secure: c.secure,
      })),
    );
    loggedIn = true;
    loginExpiry = Date.now() + SESSION_TTL;
  } catch {
    // silencioso
  }
}

/**
 * Abre um URL no Firefox persistente e devolve o HTML final (após resolver
 * desafio Cloudflare). Se o browser tiver sido fechado, relança e tenta de novo.
 */
async function openOnce(
  url: string,
  challengeTimeoutMs: number,
): Promise<string | null> {
  const ctx = await getContext();
  await ensureSession(ctx);
  const page = await ctx.newPage();
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 6500 });
    if (!(await waitReady(page, Math.min(challengeTimeoutMs, 3500))))
      return null;
    harvestCookies(ctx);
    return await page.content();
  } finally {
    await page.close().catch(() => {});
  }
}

let openChain: Promise<unknown> = Promise.resolve();

async function openWithRetry(
  url: string,
  challengeTimeoutMs: number,
): Promise<string | null> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await openOnce(url, challengeTimeoutMs);
    } catch (e) {
      lastError = e;
      const msg = String((e as Error)?.message ?? e);
      if (/closed|disconnected/i.test(msg)) {
        console.error("browser fechado — a relançar...");
        g.__rtCtx = undefined;
        g.__rtCtxPromise = undefined;
      } else if (!/aborted|detached|navigat/i.test(msg)) {
        console.error("browser open error:", e);
        return null;
      } else {
        console.error(`browser open error (tentativa ${attempt + 1}):`, msg);
      }
      await new Promise((r) => setTimeout(r, 600));
    }
  }
  console.error("browser open error:", lastError);
  return null;
}

export function open(
  url: string,
  challengeTimeoutMs = 90_000,
): Promise<string | null> {
  const started = Date.now();
  const run = () =>
    Date.now() - started > 7500
      ? Promise.resolve(null)
      : openWithRetry(url, challengeTimeoutMs);
  const p = openChain.then(run, run);
  openChain = p.then(
    () => undefined,
    () => undefined,
  );
  return p;
}

/**
 * Guarda as cookies de sessão (ex.: coladas pelo utilizador) no ficheiro.
 */
export async function setSessionCookies(
  cookies: { name: string; value: string; domain: string; path?: string }[],
): Promise<boolean> {
  if (!cookies.length) return false;
  saveSession(cookies);
  const ctx = await getContext();
  await injectSession(ctx);
  return true;
}

export function currentSessionCookies() {
  return loadSession();
}

/**
 * Lê as cookies atuais do perfil (após login manual na janela do Firefox) e
 * grava-as no ficheiro de sessão. Devolve true se existir sessão (bb_session).
 */
export async function refreshSession(): Promise<boolean> {
  const ctx = await getContext();
  try {
    // navega uma página para garantir cookies/sessão atualizadas
    const page = await ctx.newPage();
    await page
      .goto(`${RUTRACKER_BASE}/index.php`, {
        waitUntil: "domcontentloaded",
        timeout: 60_000,
      })
      .catch(() => {});
    const authenticated =
      (await waitReady(page, 12000).catch(() => false)) &&
      (await page
        .locator(
          'a[href*="logout"], #logged-in, a[href*="privmsg.php?folder=inbox"]',
        )
        .count()) > 0;
    await page.close().catch(() => {});

    const cookies = await contextCookies(ctx);
    const ok =
      authenticated &&
      cookies.some((c) => c.name === "bb_session" || c.name === "bb_data");
    // Só gravar se houver sessão: evita apagar uma sessão boa com um ficheiro
    // vazio (era o que acontecia quando a leitura das cookies falhava).
    if (!ok) return false;
    saveSession(
      cookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        httpOnly: c.httpOnly,
        secure: c.secure,
      })),
    );
    loggedIn = true;
    loginExpiry = Date.now() + SESSION_TTL;
    return true;
  } catch (e) {
    console.error("refreshSession error:", e);
    return false;
  }
}

/**
 * Faz login no RuTracker via formulário real (cookies persistem no perfil).
 */
export async function login(
  username: string,
  password: string,
): Promise<boolean> {
  if (loggedIn && Date.now() < loginExpiry) return true;
  if (Date.now() < loginFailUntil) return false;
  if (
    loadSession().some((c) => c.name === "bb_session" || c.name === "bb_data")
  ) {
    loggedIn = true;
    loginExpiry = Date.now() + SESSION_TTL;
    return true;
  }

  if (!username || !password) return false;
  const ctx = await getContext();
  const formSel = 'input[name="login_username"]';
  const hasSessionNow = async () => {
    const cs = await contextCookies(ctx);
    return (
      cs.some((c) => c.name === "bb_session") ||
      cs.some((c) => c.name === "bb_data")
    );
  };

  // O perfil persistente do Chrome pode já ter a sessão (login manual feito
  // na janela). Verificar ANTES de navegar evita o falso "form não encontrado".
  if (await hasSessionNow()) {
    await harvestCookies(ctx).catch(() => {});
    loggedIn = true;
    loginExpiry = Date.now() + SESSION_TTL;
    return true;
  }

  const page = await ctx.newPage();
  try {
    await page
      .goto(`${RUTRACKER_BASE}/login.php`, {
        waitUntil: "domcontentloaded",
        timeout: 25_000,
      })
      .catch(() => {});
    if (!(await waitReady(page, 25_000))) {
      console.error("login: Cloudflare challenge unresolved");
      return false;
    }

    // já autenticado no perfil?
    if (await hasSessionNow()) {
      await harvestCookies(ctx).catch(() => {});
      loggedIn = true;
      loginExpiry = Date.now() + SESSION_TTL;
      return true;
    }

    // O login.php pode redirecionar para index.php, onde está o formulário.
    let u = page.locator(formSel);
    if (!(await u.count())) {
      await page
        .goto(`${RUTRACKER_BASE}/index.php`, {
          waitUntil: "domcontentloaded",
          timeout: 25_000,
        })
        .catch(() => {});
      await waitReady(page, 20_000).catch(() => {});
      u = page.locator(formSel);
    }

    if (!(await u.count())) {
      // Sem formulário pode significar que a sessão já está ativa no perfil.
      const html = await page.content().catch(() => "");
      const looksLoggedIn =
        /logout\.php|login\.php\?logout|logout:\s*1|mode=viewprofile|mode=editprofile|id="logged-in|privmsg\.php\?folder=inbox/i.test(
          html,
        );
      if (looksLoggedIn || (await hasSessionNow())) {
        await harvestCookies(ctx).catch(() => {});
        loggedIn = true;
        loginExpiry = Date.now() + SESSION_TTL;
        return true;
      }
      // Diagnóstico: o Cloudflare pode devolver uma página de bloqueio (403)
      // SEM os marcadores habituais do desafio — registamos o que foi visto.
      console.error("login: form não encontrado", {
        url: page.url(),
        title: await page.title().catch(() => "?"),
        len: html.length,
        snippet: html.replace(/\s+/g, " ").slice(0, 400),
      });
      loginFailUntil = Date.now() + LOGIN_RETRY_MS;
      return false;
    }

    await u.fill(username);
    await page.locator('input[name="login_password"]').fill(password);
    await page.locator('input[type="submit"]').first().click();
    await page
      .waitForLoadState("domcontentloaded", { timeout: 30_000 })
      .catch(() => {});
    await waitReady(page, 30_000).catch(() => {});

    const cookies2 = await contextCookies(ctx);
    loggedIn =
      cookies2.some((c) => c.name === "bb_session") ||
      cookies2.some((c) => c.name === "bb_data") ||
      !(await page.content()).includes("login_username");
    if (loggedIn) {
      await harvestCookies(ctx).catch(() => {});
      loginExpiry = Date.now() + SESSION_TTL;
    }
    return loggedIn;
  } catch (e) {
    console.error("login error:", e);
    return false;
  } finally {
    await page.close().catch(() => {});
  }
}

export function isLoggedIn(): boolean {
  return loggedIn && Date.now() < loginExpiry;
}

/**
 * Abre a página de login do RuTracker numa janela do Firefox do perfil,
 * mantendo-a aberta para o utilizador entrar manualmente (cookies persistem).
 */
export async function openLoginPage(): Promise<boolean> {
  const ctx = await getContext();
  try {
    const page = await ctx.newPage();
    await page.goto(`${RUTRACKER_BASE}/login.php`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    // desafio Cloudflare: resolver automaticamente ou deixar o utilizador clicar
    waitReady(page, 30_000).catch(() => {});
    return true;
  } catch (e) {
    console.error("openLoginPage error:", e);
    return false;
  }
}

/**
 * Descarrega o ficheiro .torrent de um tópico (dl.php) com as cookies da
 * sessão do browser. Devolve null se falhar ou se vier uma página HTML
 * (desafio Cloudflare / sessão expirada) em vez do torrent.
 */
export async function downloadTorrentFile(
  topicId: string,
): Promise<Buffer | null> {
  try {
    const ctx = await getContext();
    const res = await ctx.request.get(`${RUTRACKER_BASE}/dl.php?t=${topicId}`, {
      headers: { Referer: `${RUTRACKER_BASE}/viewtopic.php?t=${topicId}` },
      timeout: 30_000,
    });
    if (!res.ok()) return null;
    const ct = res.headers()["content-type"] ?? "";
    if (/text\/html/i.test(ct)) return null;
    const body = await res.body();
    // um .torrent válido começa com "d" (bencode dict) e tem info dict
    return body.length > 50 && body[0] === 0x64 ? body : null;
  } catch (e) {
    console.error("downloadTorrentFile error:", e);
    return null;
  }
}

export async function checkRuTracker(): Promise<{
  ok: boolean;
  challenged: boolean;
  loggedIn: boolean;
}> {
  try {
    const ctx = await getContext();
    const page = await ctx.newPage();
    try {
      await page.goto(`${RUTRACKER_BASE}/index.php`, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
      const still = await waitReady(page, 10_000);
      const html = await page.content();
      // Lê a sessão directamente do perfil (path /forum/) e actualiza o
      // ficheiro de sessão; hasSessionFile sozinho dava falsos negativos.
      const cookies = await contextCookies(ctx).catch(() => []);
      const hasSessionNow = cookies.some(
        (c) => c.name === "bb_session" || c.name === "bb_data",
      );
      if (hasSessionNow) await harvestCookies(ctx).catch(() => {});
      return {
        ok: still && html.length > 0,
        challenged: !still,
        loggedIn:
          isLoggedIn() ||
          hasSessionNow ||
          loadSession().some(
            (c) => c.name === "bb_session" || c.name === "bb_data",
          ),
      };
    } finally {
      await page.close().catch(() => {});
    }
  } catch (e) {
    console.error("checkRuTracker error:", e);
    return { ok: false, challenged: false, loggedIn: isLoggedIn() };
  }
}
