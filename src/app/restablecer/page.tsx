import type { Metadata } from "next";
import Link from "next/link";
import { ResetForm } from "@/components/auth-forms";
import { PublicShell } from "@/components/ui";
import { errorText } from "@/lib/copy";

export const metadata: Metadata = { title: "Elegir contraseña nueva", robots: { index: false } };

export default async function Restablecer({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const q = await searchParams;
  return (
    <PublicShell>
      <div className="mx-auto max-w-md px-4 py-14">
        <h1 className="text-3xl">Elegir contraseña nueva</h1>
        {q.token && !q.error ? (
          <div className="card mt-6"><ResetForm token={q.token} /></div>
        ) : (
          <>
            <p role="alert" className="mt-4 rounded-lg border border-danger bg-danger-bg p-3 text-danger">{errorText(q.error ?? "INVALID_TOKEN")}</p>
            <p className="mt-4"><Link className="link" href="/recuperar">Pedir un enlace nuevo</Link></p>
          </>
        )}
      </div>
    </PublicShell>
  );
}
