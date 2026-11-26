import { FAQ } from "@/lib/faq";

export function Faq({ limit }: { limit?: number }) {
  return (
    <div className="divide-y divide-line border-y border-line">
      {FAQ.slice(0, limit).map((f) => (
        <details key={f.q} className="group py-4">
          <summary className="cursor-pointer list-none font-display text-[1.12rem] font-semibold marker:hidden [&::-webkit-details-marker]:hidden">
            <span className="flex items-start justify-between gap-4">{f.q}<span aria-hidden className="mt-0.5 text-2xl leading-none text-ink transition-transform duration-200 group-open:rotate-45">+</span></span>
          </summary>
          <p className="mt-2 max-w-[62ch] text-muted">{f.a}</p>
        </details>
      ))}
    </div>
  );
}
