import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { NameForm, ReviewShell } from "@/components/review-shell";
import { Flash, StatusBadge } from "@/components/ui";
import { fmtDateTime } from "@/lib/limits";
import { reviewerContext, reviewerPieces } from "@/server/review";

export const metadata: Metadata = { title: "Revisión", robots: { index: false, follow: false } };

export default async function Review({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const ctx = await reviewerContext((await cookies()).get("vb_rv")?.value);
  if (!ctx) redirect("/enlace-no-disponible");
  const pieces = await reviewerPieces(ctx);
  return (
    <ReviewShell ctx={ctx}>
      <Flash ok={q.ok} err={q.err} />
      <h1 className="text-3xl">{ctx.project.name}</h1>
      <p className="mt-1 text-muted">Estas son las piezas publicadas para tu revisión.</p>
      {!ctx.canWrite && <p role="note" className="mt-4 rounded-lg border border-warn bg-warn-bg p-3 text-warn">Esta revisión está cerrada para nuevos comentarios y decisiones. Todavía puedes ver las piezas.</p>}
      <div className="mt-6">{ctx.displayName ? (
        <details><summary className="cursor-pointer text-sm">Revisas como <strong>{ctx.displayName}</strong> · cambiar nombre</summary><div className="mt-2"><NameForm back="/review" current={ctx.displayName} /></div></details>
      ) : <NameForm back="/review" />}</div>
      {pieces.length === 0 ? <p className="mt-8 text-muted">Todavía no hay piezas publicadas.</p> : (
        <ul className="mt-8 divide-y divide-line rounded-xl border border-line bg-card">
          {pieces.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-4">
              <div><Link className="link text-lg font-semibold" href={`/review/piezas/${p.id}`}>{p.title}</Link>
                <p className="text-sm text-muted">Versión vigente {p.published_no}{p.decision_by ? ` · decisión de ${p.decision_by}, ${fmtDateTime(p.decided_at!)}` : " · esperando tu revisión"}</p></div>
              <StatusBadge status={p.status} />
            </li>
          ))}
        </ul>
      )}
    </ReviewShell>
  );
}
