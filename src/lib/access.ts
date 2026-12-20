import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
let secret = process.env.ADDON_SECRET;
function key() {
  if (secret) return secret;
  const dir = join(homedir(), ".rutracker-addon");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "addon.key");
  try {
    writeFileSync(path, randomBytes(32).toString("hex"), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  secret = readFileSync(path, "utf8").trim();
  if (secret.length < 32) throw new Error("Chave local inválida");
  return secret;
}
export function issue(mask: number) {
  if (!Number.isInteger(mask) || mask < 1 || mask > 15)
    throw new Error("Fontes inválidas");
  return `${mask}.${createHmac("sha256", key()).update(`nuvio:${mask}`).digest("base64url")}`;
}
export function decodeConfig(token: string) {
  if (!/^(?:[1-9]|1[0-5])\.[\w-]{43}$/.test(token)) return null;
  const mask = Number(token.split(".")[0]);
  if (!timingSafeEqual(Buffer.from(issue(mask)), Buffer.from(token)))
    return null;
  return {
    mask,
    username: process.env.RUTRACKER_USERNAME || "",
    password: process.env.RUTRACKER_PASSWORD || "",
  };
}
export function allowed(token: string, id: string) {
  const bit = id.startsWith("ny-")
    ? 8
    : id.startsWith("bt-")
      ? 4
      : /^(wwe-)?ex-/.test(id)
        ? 2
        : id.startsWith("tt")
          ? 15
          : 1;
  return !!((decodeConfig(token)?.mask || 0) & bit);
}
export function catalogBit(id: string) {
  return (
    (
      {
        "rutracker-search": 1,
        wwe: 1,
        ext: 2,
        "wwe-ext": 2,
        btdig: 4,
        nyaa: 8,
      } as Record<string, number>
    )[id] || 0
  );
}
export function localPanel(req: Request) {
  if (process.env.LOCAL_PANEL !== "1") return true;
  return (
    /^(localhost|127\.0\.0\.1)(:3000)?$/.test(req.headers.get("host") || "") &&
    !req.headers.has("x-forwarded-for-original") &&
    !req.headers.has("tailscale-user-login") &&
    !req.headers.has("tailscale-funnel-request") &&
    (!req.headers.get("x-forwarded-for") ||
      ["127.0.0.1", "::1"].includes(req.headers.get("x-forwarded-for")!))
  );
}
