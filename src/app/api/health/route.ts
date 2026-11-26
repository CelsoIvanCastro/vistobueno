import { db } from "@/server/db";

// Comprobación de salud limitada para el monitor del hosting: solo dice si la app llega a su base y si ésta declara el
// mismo entorno (db.q lo exige). No devuelve versión, entorno, nombres ni detalles de error.
export const dynamic = "force-dynamic";
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    await db.q("select 1");
    return Response.json({ ok: true }, { headers });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers });
  }
}
