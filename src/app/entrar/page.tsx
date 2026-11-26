import type { Metadata } from "next";
import Link from "next/link";
import { LoginForm } from "@/components/auth-forms";
import { PublicShell } from "@/components/ui";
import { errorText } from "@/lib/copy";
import { safePath } from "@/server/http";
import { signupOpen } from "@/server/launch";

export const metadata: Metadata = { title: "Entrar" };

export default async function Entrar({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const q = await searchParams;
  return (
    <PublicShell>
      <div className="mx-auto max-w-md px-4 py-14">
        <h1 className="text-3xl">Entrar</h1>
        {q.error && <p role="alert" className="mt-4 rounded-lg border border-danger bg-danger-bg p-3 text-danger">{errorText(q.error)}</p>}
        <div className="card mt-6"><LoginForm next={safePath(q.next, "/app")} /></div>
        <p className="mt-4 text-sm text-muted"><Link className="link" href="/recuperar">Olvidé mi contraseña</Link> {signupOpen() && <>· <Link className="link" href="/registro">Crear cuenta</Link></>} · <Link className="link" href="/reenviar">Reenviar confirmación</Link></p>
      </div>
    </PublicShell>
  );
}
