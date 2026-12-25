export const dynamic = "force-dynamic";

// A aplicação funciona sem PostgreSQL; este endpoint só confirma que o servidor responde.
export async function GET() {
  return Response.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } },
  );
}
