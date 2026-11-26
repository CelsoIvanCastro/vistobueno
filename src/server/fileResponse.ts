import { json } from "./http";
import type { Stored } from "./storage";

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

// Siempre privado y sin sniffing; el tipo sale de la validación al subir, no del navegador.
export function fileResponse(stored: Stored | null, obj: { mime: string; bytes: number }, id: string, download: boolean): Response {
  if (!stored) return json({ ok: false, error: "not_found" }, 404);
  return new Response(stored.body, {
    headers: {
      "Content-Type": obj.mime,
      "Content-Length": String(obj.bytes),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="vistobueno-${id.slice(0, 8)}.${EXT[obj.mime]}"`,
    },
  });
}
