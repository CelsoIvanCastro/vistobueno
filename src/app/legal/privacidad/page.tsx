import type { Metadata } from "next";
import { LegalPage, Responsible } from "@/components/legal";
import { Pending } from "@/components/ui";

export const metadata: Metadata = { title: "Aviso de privacidad" };

export default function Privacidad() {
  return (
    <LegalPage title="Aviso de privacidad">
      <h2>Responsable</h2>
      <Responsible />
      <h2>Qué datos tratamos y para qué</h2>
      <table>
        <caption className="sr-only">Datos tratados, a quién corresponden y para qué</caption>
        <thead><tr><th>Dato</th><th>Persona</th><th>Finalidad</th></tr></thead>
        <tbody>
          <tr><td>Correo y contraseña (guardada solo como hash)</td><td>Propietarios</td><td>Crear y proteger tu cuenta, verificar tu correo, recuperar acceso.</td></tr>
          <tr><td>Nombre del espacio, proyectos, piezas, imágenes, textos, notas internas</td><td>Propietarios</td><td>Prestar el servicio de revisión.</td></tr>
          <tr><td>Nombre que escribe quien revisa, comentarios y decisiones</td><td>Revisores</td><td>Mostrar quién comentó o decidió y cuándo. No verificamos identidad ni pedimos cuenta, teléfono ni domicilio.</td></tr>
          <tr><td>Órdenes y pagos (estado, importe, identificador del pago)</td><td>Propietarios</td><td>Activar el acceso pagado y atender soporte. Los datos de tarjeta los procesa Mercado Pago; no los recibimos.</td></tr>
          <tr><td>Solicitudes de soporte y de reembolso</td><td>Propietarios</td><td>Atenderlas y darles seguimiento.</td></tr>
          <tr><td>Datos técnicos: dirección IP y navegador en las sesiones de acceso; huella (hash) de la IP en eventos de seguridad</td><td>Todas</td><td>Seguridad: detectar accesos fallidos y abusos. No usamos esos datos para publicidad.</td></tr>
          <tr><td>Eventos de uso del servicio (inicio de prueba, primer proyecto, primera revisión externa, primer pago, días de uso)</td><td>Propietarios</td><td>Medir el funcionamiento del producto con datos propios y agregados. Sin píxeles publicitarios ni rastreo de terceros.</td></tr>
        </tbody>
      </table>
      <p>No tratamos datos sensibles a propósito: si tus diseños o comentarios los contienen, la responsabilidad de subirlos es tuya. El servicio está dirigido a personas adultas; no recabamos datos de menores de manera intencional.</p>
      <h2>Proveedores y transferencias</h2>
      <ul>
        <li>Alojamiento de la aplicación, base de datos y almacenamiento de archivos: <Pending>proveedor(es) elegido(s) y país del tratamiento</Pending>.</li>
        <li>Pagos: Mercado Pago, que trata los datos de pago bajo su propio aviso de privacidad.</li>
        <li>Correo transaccional (verificación, recuperación, avisos): <Pending>proveedor de correo elegido</Pending>.</li>
      </ul>
      <p>No vendemos datos y no compartimos datos con terceros con fines publicitarios.</p>
      <h2>Cuánto tiempo conservamos los datos</h2>
      <table>
        <caption className="sr-only">Plazos de conservación por tipo de dato</caption>
        <thead><tr><th>Dato</th><th>Plazo</th></tr></thead>
        <tbody>
          <tr><td>Cuenta y contenido de trabajo</td><td>Mientras tengas acceso vigente y 30 días más de solo lectura y exportación. Después puede eliminarse previo aviso por correo. Puedes eliminarlo antes desde tu cuenta.</td></tr>
          <tr><td>Sesiones de propietarios / de revisores</td><td>Hasta 7 días / hasta 30 días o la vigencia del enlace, lo que ocurra primero.</td></tr>
          <tr><td>Eventos de seguridad</td><td>90 días.</td></tr>
          <tr><td>Órdenes y pagos</td><td>Se conservan al eliminar la cuenta, sin vínculo con tu contenido, por obligaciones contables: <Pending>plazo de conservación según asesoría fiscal</Pending>.</td></tr>
          <tr><td>Copias de respaldo del proveedor</td><td><Pending>política de respaldos del hosting elegido</Pending>. Un borrado no es instantáneo en copias de respaldo.</td></tr>
        </tbody>
      </table>
      <h2>Tus derechos</h2>
      <p>Puedes acceder a tus datos y exportarlos, corregirlos (por ejemplo el nombre del espacio), eliminarlos (eliminación de cuenta desde la sección Cuenta, con tu contraseña) y oponerte a su tratamiento. Si necesitas ayuda para ejercer estos derechos, escribe desde Soporte o al contacto del responsable. <Pending>procedimiento y plazos de atención de derechos ARCO definidos por el responsable</Pending>.</p>
      <h2>Cookies</h2>
      <p>Solo usamos almacenamiento estrictamente necesario. Detalle en la <a className="link" href="/legal/cookies">política de cookies</a>.</p>
      <h2>Cambios a este aviso</h2>
      <p>Si cambia, publicaremos la versión nueva aquí y, si afecta tus derechos, te avisaremos por correo. Al registrarte guardamos la versión y fecha que aceptaste.</p>
    </LegalPage>
  );
}
