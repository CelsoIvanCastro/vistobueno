import type { Metadata } from "next";
import { LegalPage } from "@/components/legal";

export const metadata: Metadata = { title: "Política de cookies" };

export default function Cookies() {
  return (
    <LegalPage title="Cookies y almacenamiento">
      <p>VistoBueno solo usa cookies estrictamente necesarias para que el servicio funcione. No usamos cookies de analítica, publicidad ni rastreo de terceros, y no guardamos nada en el almacenamiento local del navegador. Por eso no mostramos un banner para aceptar cookies opcionales: no hay cookies opcionales que bloquear. Si algún día se agregaran, se bloquearían hasta tu consentimiento y podrías cambiar tu elección.</p>
      <table>
        <caption className="sr-only">Cookies que usa VistoBueno</caption>
        <thead><tr><th>Nombre</th><th>Para qué sirve</th><th>Duración</th><th>Quién</th></tr></thead>
        <tbody>
          <tr><td><code>vb.session_token</code> (con prefijo <code>__Secure-</code> en HTTPS)</td><td>Mantener tu sesión de propietario. HttpOnly: los scripts no pueden leerla.</td><td>Hasta 7 días; se borra al cerrar sesión.</td><td>Propia</td></tr>
          <tr><td><code>vb_rv</code></td><td>Sesión de revisión: permite quitar el secreto del enlace de la dirección y recordar que ya abriste el enlace. HttpOnly, solo para la ruta de revisión.</td><td>Hasta 30 días o la vigencia del enlace.</td><td>Propia</td></tr>
          <tr><td><code>vb_flash_link</code></td><td>Mostrarte una sola vez el enlace de revisión que acabas de crear. HttpOnly.</td><td>2 minutos.</td><td>Propia</td></tr>
        </tbody>
      </table>
      <p>Al pagar, Mercado Pago puede usar sus propias cookies en su página; se rigen por su política.</p>
    </LegalPage>
  );
}
