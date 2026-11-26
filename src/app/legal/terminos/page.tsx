import type { Metadata } from "next";
import { LegalPage, Responsible } from "@/components/legal";
import { Pending } from "@/components/ui";
import { PLAN, fmtBytes, fmtMoney } from "@/lib/limits";

export const metadata: Metadata = { title: "Términos del servicio" };

export default function Terminos() {
  return (
    <LegalPage title="Términos del servicio">
      <h2>Quién presta el servicio</h2>
      <Responsible />
      <h2>Qué es VistoBueno</h2>
      <p>Una herramienta para que un profesional suba una imagen con su texto, la comparta con su cliente por un enlace, reciba comentarios, publique correcciones y conserve el registro de la decisión de cada versión. El servicio es para personas adultas.</p>
      <h2>Precio, periodos y renovación</h2>
      <ul>
        <li>Plan único: {fmtMoney(PLAN.priceCents)} (precio final) por {PLAN.accessDays} días, pago único. No hay renovación automática ni cargos recurrentes; para continuar, pagas de nuevo.</li>
        <li>Prueba de {PLAN.trial.days} días sin tarjeta, una vez por cuenta con correo verificado: {PLAN.trial.projects} proyecto activo, {PLAN.trial.pieces} piezas nuevas y {fmtBytes(PLAN.trial.bytes)} de almacenamiento.</li>
        <li>Una compra anticipada o durante la prueba conserva el tiempo ya concedido. El acceso se activa cuando el servidor confirma el pago con Mercado Pago.</li>
        <li>No cobramos comisiones adicionales al pagar. Las comisiones del procesador son un costo del servicio, no un cargo para ti.</li>
      </ul>
      <h2>Límites del plan</h2>
      <ul>
        <li>Hasta {PLAN.paid.projects} proyectos activos (uno por cliente), {PLAN.paid.pieces} piezas nuevas por periodo pagado, {fmtBytes(PLAN.paid.bytes)} de almacenamiento (originales, versiones y derivados) y {PLAN.paid.versions} versiones por pieza. Los revisores externos no tienen costo.</li>
        <li>Borrar piezas no restaura el contador de piezas nuevas. Archivar libera cupo de proyectos activos, pero no almacenamiento; solo borrar archivos lo libera.</li>
        <li>Imágenes JPEG, PNG o WebP de hasta 4 MB. No se admiten SVG, PDF, video ni ejecutables.</li>
      </ul>
      <h2>Cuando vence tu acceso</h2>
      <p>No puedes crear, editar, compartir revisiones nuevas ni recibir decisiones externas. Durante {PLAN.graceDays} días adicionales conservas lectura, exportación, renovación y eliminación. Después, el contenido de trabajo puede eliminarse, previo aviso por correo.</p>
      <h2>Enlaces de revisión</h2>
      <p>Un enlace autoriza a quien lo tenga a ver las piezas publicadas del proyecto, comentar y decidir sin crear cuenta. Tú eres responsable de con quién lo compartes. Vence a los 30 días y puedes renovarlo o revocarlo; no podemos retirar copias que alguien ya descargó.</p>
      <h2>Tus archivos</h2>
      <p>Conservas la titularidad de lo que subes. Nos autorizas únicamente a almacenarlo y mostrarlo para operar el servicio. Declaras que tienes derecho a usar ese contenido y a compartirlo con tus clientes.</p>
      <h2>Qué significa una aprobación</h2>
      <p>Es un registro dentro de VistoBueno: nombre que escribió la persona (no verificado), fecha y versión exacta. No es una firma electrónica certificada ni sustituye un contrato.</p>
      <h2>Reembolsos</h2>
      <p>Ver la <a className="link" href="/legal/reembolsos">política de reembolsos</a>.</p>
      <h2>Disponibilidad y soporte</h2>
      <p>El soporte es asíncrono, mediante el formulario de tu cuenta. <Pending>compromisos de disponibilidad y tiempos de respuesta, si el responsable decide ofrecerlos</Pending></p>
      <h2>Responsabilidad, ley aplicable y jurisdicción</h2>
      <p><Pending>limitación de responsabilidad, ley aplicable y tribunales competentes; requieren revisión legal para México</Pending></p>
    </LegalPage>
  );
}
