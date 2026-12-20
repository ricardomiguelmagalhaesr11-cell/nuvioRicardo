import { searchTitles } from "@/lib/imdb";
import { localPanel } from "@/lib/access";
export async function GET(req: Request) {
  if (!localPanel(req))
    return Response.json({ error: "Abre o painel no PC." }, { status: 403 });
  const params = new URL(req.url).searchParams;
  const q = params.get("q")?.trim();
  if (!q || q.length > 100)
    return Response.json({ error: "Título inválido" }, { status: 400 });
  const type = params.get("type") === "series" ? "series" : "movie";
  const results = await searchTitles(q, type);
  return Response.json({ results: results.slice(0, 12) });
}
