import { fileResponse } from "@/server/fileResponse";
import { json, readCookie } from "@/server/http";
import { reviewerContext, reviewerObject } from "@/server/review";
import { storage } from "@/server/storage";
import { isUuid } from "@/server/validate";

// Imagen para el revisor: solo si pertenece a una versión PUBLICADA del proyecto compartido y el enlace sigue vigente.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await reviewerContext(readCookie(req.headers, "vb_rv"));
  if (!ctx || !isUuid(id)) return json({ ok: false, error: "not_found" }, 404);
  const obj = await reviewerObject(ctx, id.toLowerCase());
  if (!obj) return json({ ok: false, error: "not_found" }, 404);
  return fileResponse(await storage().get(obj.storage_key), obj, id, false);
}
