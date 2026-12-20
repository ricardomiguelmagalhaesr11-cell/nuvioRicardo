import { issue, localPanel } from "@/lib/access";
import { hasSession } from "@/lib/session";
export async function POST(req: Request) {
  if (
    !localPanel(req) ||
    req.headers.get("content-type") !== "application/json" ||
    req.headers.get("sec-fetch-site") === "cross-site"
  )
    return Response.json(
      { error: "Usa o painel local no PC." },
      { status: 403 },
    );
  const data = await req.json().catch(() => null);
  if (!Number.isInteger(data?.mask) || data.mask < 1 || data.mask > 15)
    return Response.json(
      { error: "Escolhe pelo menos uma fonte." },
      { status: 400 },
    );
  const local = process.env.LOCAL_PANEL === "1";
  if (data.action === "login" || data.action === "save") {
    if (!local)
      return Response.json(
        { error: "Para iniciar sessão, abre iniciar-site.bat no teu PC." },
        { status: 403 },
      );
    try {
      const { openLoginPage, refreshSession } = await import("@/lib/browser");
      const ok = await (data.action === "login"
        ? openLoginPage()
        : refreshSession());
      if (!ok) throw new Error();
    } catch {
      return Response.json(
        {
          error:
            "Não foi possível confirmar a sessão. Verifica o Chrome e o login em rutracker.org.",
        },
        { status: 502 },
      );
    }
  }
  return Response.json(
    {
      path: `/api/stremio/${issue(data.mask)}/manifest.json`,
      base: process.env.ADDON_PUBLIC_URL || "",
      local,
      session: hasSession(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
