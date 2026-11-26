import type { Metadata } from "next";
import { Logo, SkipLink } from "@/components/ui";

export const metadata: Metadata = { title: "Enlace no disponible", robots: { index: false } };

export default function NoDisponible() {
  return (
    <>
      <SkipLink />
      <main id="contenido" tabIndex={-1} className="mx-auto max-w-lg px-4 py-20">
        <Logo href="/" />
        <h1 className="mt-8 text-3xl">Este enlace no está disponible</h1>
        <p className="mt-3 text-muted">El enlace pudo vencer, haber sido revocado o no existir. Pide uno nuevo a la persona que te lo compartió.</p>
      </main>
    </>
  );
}
