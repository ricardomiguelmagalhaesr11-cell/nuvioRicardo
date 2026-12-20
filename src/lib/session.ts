import * as os from "os";
import * as path from "path";
import * as fs from "fs";
import type { BrowserContext } from "playwright-core";

const SESSION_FILE =
  process.env.RUTRACKER_SESSION_FILE ||
  path.join(os.homedir(), ".rutracker-addon", "session.json");

export interface SessionCookie {
  name: string;
  value: string;
  domain: string;
  path?: string;
  httpOnly?: boolean;
  secure?: boolean;
}

function currentHost(): string {
  try {
    return new URL("https://rutracker.org/forum").hostname.toLowerCase();
  } catch {
    return "rutracker.org";
  }
}

function matchesHost(domain: string): boolean {
  const d = domain.replace(/^\./, "").toLowerCase();
  const h = currentHost();
  return h === d || h.endsWith(`.${d}`);
}

export function loadSession(): SessionCookie[] {
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ SESSION_FILE)) return [];
    const raw = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ SESSION_FILE, "utf-8"));
    return Array.isArray(raw)
      ? (raw as SessionCookie[]).filter((c) => c && matchesHost(c.domain ?? ""))
      : [];
  } catch (e) {
    console.error("loadSession error:", e);
    return [];
  }
}

export function saveSession(cookies: SessionCookie[]): void {
  try {
    fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
    fs.writeFileSync(
      SESSION_FILE,
      JSON.stringify(
        cookies.filter((c) => !CF_COOKIE_RE.test(c.name)),
        null,
        2,
      ),
      { mode: 0o600 },
    );
  } catch (e) {
    console.error("saveSession error:", e);
  }
}

/**
 * Cookies geridas pelo próprio Cloudflare (cf_clearance está preso ao IP+UA e
 * expira rápido). Reinjetá-las de um ficheiro antigo provoca loops de desafio,
 * por isso são sempre ignoradas — o browser trata delas sozinho.
 */
const CF_COOKIE_RE = /^(cf_clearance|__cf_bm|__cfruid|cf_chl_|__cf_chl_)/i;

/** Injeta as cookies de sessão guardadas num contexto. */
export async function injectSession(ctx: BrowserContext): Promise<void> {
  const cookies = loadSession().filter((c) => !CF_COOKIE_RE.test(c.name));
  if (!cookies.length) return;
  await ctx.addCookies(
    cookies.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path ?? "/",
      httpOnly: c.httpOnly ?? false,
      secure: c.secure ?? true,
      sameSite: "Lax" as const,
    })),
  );
}

/** Verdadeiro se existir uma sessão guardada com bb_session/bb_data. */
export function hasSession(): boolean {
  return loadSession().some(
    (c) => c.name === "bb_session" || c.name === "bb_data",
  );
}
