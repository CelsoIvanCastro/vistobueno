import type { Metadata } from "next";
import Link from "next/link";
import { ForgotForm } from "@/components/auth-forms";
import { PublicShell } from "@/components/ui";

export const metadata: Metadata = { title: "Recuperar contraseña" };

export default function Recuperar() {
  return (
    <PublicShell>
      <div className="mx-auto max-w-md px-4 py-14">
        <h1 className="text-3xl">Recuperar contraseña</h1>
        <p className="mt-2 text-muted">Escribe tu correo. Si tiene una cuenta, te enviamos un enlace de un solo uso.</p>
        <div className="card mt-6"><ForgotForm /></div>
        <p className="mt-4 text-sm text-muted"><Link className="link" href="/entrar">Volver a entrar</Link></p>
      </div>
    </PublicShell>
  );
}
