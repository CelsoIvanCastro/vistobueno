import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { cache } from "react";
import { getAuth } from "./auth";
import { DomainError } from "./errors";
import { loadAccess, ensureWorkspace, track, type Access, type Workspace } from "./workspace";

export type Owner = { user: { id: string; email: string; name: string }; ws: Workspace };

// Para rutas de API: sesión desde las cabeceras de la petición (o null).
export async function ownerFromHeaders(h: Headers): Promise<Owner | null> {
  const s = await getAuth().api.getSession({ headers: h });
  if (!s?.user) return null;
  return { user: { id: s.user.id, email: s.user.email, name: s.user.name }, ws: await ensureWorkspace(s.user.id) };
}

// Para páginas: cada página protegida lo llama (no se confía solo en el layout). Una vez por petición.
export const requireOwner = cache(async (): Promise<Owner & { access: Access }> => {
  const o = await ownerFromHeaders(await headers());
  if (!o) redirect("/entrar");
  await track(o.ws.id, "active_day");
  return { ...o, access: await loadAccess(o.ws.id) };
});

// Un id inexistente o de otra cuenta se ve igual: 404.
export async function orNotFound<T>(p: Promise<T>): Promise<T> {
  try { return await p; } catch (e) {
    if (e instanceof DomainError && e.code === "not_found") notFound();
    throw e;
  }
}
