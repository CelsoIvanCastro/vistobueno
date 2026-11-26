import type { Metadata } from "next";
import Link from "next/link";
import { ResendForm } from "@/components/auth-forms";
import { PublicShell } from "@/components/ui";

export const metadata: Metadata = { title: "Reenviar confirmación" };

export default function Reenviar() {
  return (
    <PublicShell>
      <div className="mx-auto max-w-md px-4 py-14">
        <h1 className="text-3xl">Reenviar el enlace de confirmación</h1>
        <p className="mt-2 text-muted">Si tu correo quedó pendiente de confirmar, pide un enlace nuevo. No hace falta crear otra cuenta y tu prueba no se reinicia. Hay un límite de solicitudes por hora.</p>
        <div className="card mt-6"><ResendForm /></div>
        <p className="mt-4 text-sm text-muted"><Link className="link" href="/entrar">Volver a entrar</Link></p>
      </div>
    </PublicShell>
  );
}
