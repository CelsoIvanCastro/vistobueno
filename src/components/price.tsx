import { PLAN, fmtBytes, fmtMoney } from "@/lib/limits";
import { IconCheck } from "./icons";
import { business } from "@/server/business";
import { env } from "@/server/env";

// Precio final y desglose de impuestos solo si el responsable lo configuró (no se inventa).
export function PriceNote() {
  const pct = business().taxIncludedPercent;
  const total = PLAN.priceCents;
  const base = pct ? Math.round(total / (1 + pct / 100)) : null;
  return (
    <p className="text-sm text-muted">
      {fmtMoney(total)}: precio final, sin comisiones ni cargos adicionales al pagar.
      {base !== null && <> Incluye impuestos ({pct} %): base {fmtMoney(base)} + impuesto {fmtMoney(total - base)}.</>}
      {(env().signupMax !== undefined || env().storageCap !== undefined) && <> Beta con cupo limitado: los límites de arriba son el tope por cuenta, no una reserva; la capacidad de archivos es compartida entre todas las cuentas y, si se agota, el archivo no se acepta y se te informa.</>}
    </p>
  );
}

export function LimitsList({ tier }: { tier: "paid" | "trial" }) {
  const l = PLAN[tier];
  const items = [
    `${l.projects} ${l.projects === 1 ? "proyecto activo" : "proyectos activos"} (un proyecto por cliente)`,
    `${l.pieces} piezas nuevas ${tier === "paid" ? `en cada periodo de ${PLAN.accessDays} días` : "durante la prueba"}`,
    `${fmtBytes(l.bytes)} de almacenamiento (originales y versiones)`,
    `Hasta ${l.versions} versiones por pieza`,
    "Revisores externos sin costo por asiento",
  ];
  return (
    <ul className="space-y-2 text-sm">
      {items.map((t) => <li key={t} className="flex items-start gap-2.5"><IconCheck width={16} height={16} strokeWidth={2.2} className="mt-0.5 shrink-0" />{t}</li>)}
    </ul>
  );
}
