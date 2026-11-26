import type { Metadata } from "next";
import { LegalPage } from "@/components/legal";
import { Pending } from "@/components/ui";
import { PLAN, fmtMoney } from "@/lib/limits";

export const metadata: Metadata = { title: "Política de reembolsos" };

export default function Reembolsos() {
  return (
    <LegalPage title="Política de reembolsos">
      <h2>Cómo solicitarlo</h2>
      <p>Desde tu cuenta, en la sección Pagos, elige el pago aprobado y envía tu solicitud con el motivo. Verás su referencia y estado: solicitada, en revisión, aprobada, rechazada o reembolsada. Una solicitud no devuelve dinero por sí sola.</p>
      <h2>Qué se reembolsa</h2>
      <p>El plan cuesta {fmtMoney(PLAN.priceCents)} por {PLAN.accessDays} días, pago único y sin renovación automática, por lo que no hay cobros recurrentes que cancelar.</p>
      <ul>
        <li>Plazo para solicitar reembolso: <Pending>número de días que decide el responsable</Pending>.</li>
        <li>Condiciones (reembolso total o proporcional, uso del servicio durante el periodo): <Pending>decisión comercial del responsable</Pending>.</li>
        <li>Tiempo estimado para resolver y devolver: <Pending>decisión del responsable y del procesador de pagos</Pending>.</li>
      </ul>
      <h2>Qué pasa con tu acceso</h2>
      <p>Cuando un pago se reembolsa o se revierte (contracargo), se retira únicamente el periodo correspondiente a ese pago. Los demás periodos pagados legítimamente se conservan.</p>
      <h2>Tus derechos</h2>
      <p>Esta política no limita los derechos que la ley aplicable te reconozca como consumidor. Las devoluciones se hacen por el mismo medio con que pagaste, a través de Mercado Pago.</p>
    </LegalPage>
  );
}
