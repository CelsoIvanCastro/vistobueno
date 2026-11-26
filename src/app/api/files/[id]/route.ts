import { json } from "@/server/http";
import { ownerObject } from "@/server/files";
import { ownerFromHeaders } from "@/server/session";
import { storage } from "@/server/storage";
import { isUuid } from "@/server/validate";
import { fileResponse } from "@/server/fileResponse";

// Descarga autorizada de un archivo del propietario. Una ruta difícil de adivinar no es autorización:
// se comprueba sesión y pertenencia al espacio en cada petición.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const owner = await ownerFromHeaders(req.headers);
  if (!owner) return json({ ok: false, error: "unauthorized" }, 401);
  if (!isUuid(id)) return json({ ok: false, error: "not_found" }, 404);
  const obj = await ownerObject(owner.ws.id, id.toLowerCase());
  if (!obj) return json({ ok: false, error: "not_found" }, 404);
  return fileResponse(await storage().get(obj.storage_key), obj, id, new URL(req.url).searchParams.has("download"));
}
