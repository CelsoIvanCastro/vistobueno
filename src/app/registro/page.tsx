import type { Metadata } from "next";
import Link from "next/link";
import { RegisterForm } from "@/components/auth-forms";
import { PublicShell } from "@/components/ui";
import { PLAN } from "@/lib/limits";
import { signupOpen } from "@/server/launch";

export const metadata: Metadata = { title: "Crear cuenta" };

export default function Registro() {
  if (!signupOpen()) {
    return (
      <PublicShell>
        <div className="mx-auto max-w-md px-4 py-14">
          <h1 className="text-3xl">Todavía no abrimos</h1>
          <p className="mt-2 text-muted">VistoBueno está en prelanzamiento: el registro y la compra aún no están disponibles. Mientras tanto puedes ver cómo funciona con un ejemplo ficticio.</p>
          <p className="mt-6"><Link className="btn btn-primary" href="/ejemplo">Ver ejemplo</Link></p>
        </div>
      </PublicShell>
    );
  }
  return (
    <PublicShell>
      <div className="mx-auto max-w-md px-4 py-14">
        <h1 className="text-3xl">Prueba gratis {PLAN.trial.days} días</h1>
        <p className="mt-2 text-muted">Solo pedimos correo y contraseña. Sin tarjeta. Una prueba por cuenta con correo verificado.</p>
        <div className="card mt-6"><RegisterForm /></div>
        <p className="mt-4 text-sm text-muted">¿Ya tienes cuenta? <Link className="link" href="/entrar">Entrar</Link> · ¿No llegó el correo? <Link className="link" href="/reenviar">Pedir reenvío</Link></p>
      </div>
    </PublicShell>
  );
}
