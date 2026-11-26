# VistoBueno — publicación y puesta en marcha (6-oct-2026, ronda 9)

Sustituye al informe de la ronda 8. Separa lo **verificado**, lo **pendiente** y lo **bloqueado**; no declara abierta la operación comercial: **no lo está** (sección 0 y 6).

## 0. Estado en una línea
**La web pública está en producción en modo prelanzamiento y el recorrido completo funciona sobre HTTPS en un entorno sandbox idéntico; la apertura al público (registro y contratación) sigue cerrada a propósito porque faltan cuatro cosas que solo tú puedes dar: dominio con remitente de correo verificado, secreto del webhook y credenciales live de Mercado Pago, datos del responsable y una decisión sobre capacidad.** Con la configuración actual el registro responde 403 y la landing ofrece «Recorrer el ejemplo»; no hay botón de compra ni «Probar gratis» que no funcione.

## 1. URLs, entornos y versión
| Entorno | URL | Qué es | Estado |
|---|---|---|---|
| **Producción** | **https://vistobueno-pruebas.netlify.app** (la URL de siempre) | `APP_ENV=production`, Supabase de **producción** (proyecto nuevo `vistobueno-produccion`, `waaxiwgegxkveubzfyqq`, us-east-2, base declarada `production`, bucket privado propio), secretos propios, jobs programados | Pública, **prelanzamiento** (registro y compra cerrados) |
| **Sandbox** | https://sandbox--vistobueno-pruebas.netlify.app | `APP_ENV=development`, Supabase de pruebas, Mercado Pago de prueba, correo solo a `celsoivan2007@gmail.com`, banner «Entorno de pruebas», `noindex` | Público (se desactivó la protección de Netlify para los despliegues no productivos, necesario para el webhook de pruebas y las comprobaciones externas) |
| Hosting | Netlify, plan **Free** (equipo VistoBueno, sitio `e729bbda-…`), región de funciones us-east-2 | Un solo sitio con variables **por contexto**: `production` ↔ producción; `branch-deploy`/`deploy-preview` ↔ sandbox | — |
| Versión | `package.json` 0.1.0, migraciones 0001–0016. Despliegue de producción: `6ac5204f0e5151b727d26173` (6-oct-2026). Código sin confirmar en Git | | |

El proyecto de Vercel `vistobueno-pruebas` (creado en la ronda 8) queda sin uso; no tiene despliegues ni costo.

## 2. Qué se hizo en esta ronda
- **Producción separada y limpia:** proyecto Supabase nuevo, migraciones con la política segura (rol `vb_app` con contraseña fuerte propia, sin tabla del simulador de pagos), `db:declare-env -- production`, bucket privado, secretos propios (`BETTER_AUTH_SECRET`, `CRON_SECRET`, contraseñas) distintos de los de pruebas. No se convirtió ninguna base de pruebas ni se copiaron usuarios o beneficios ficticios.
- **Netlify en lugar de Vercel:** variables por contexto, despliegue de producción y de sandbox, corrección del error que impedía usar la app en Netlify (binarios de **sharp para Linux** no incluidos al compilar desde macOS: `scripts/netlify-prepare.sh` + `outputFileTracingIncludes`).
- **Tareas realmente programadas:** una función programada de Netlify (`netlify/functions/vb-jobs.mts`) cada 10 minutos decide con `src/lib/job-schedule.ts` qué toca: `mail` cada 10 min, `reconcile` cada 30 min, `uploads` cada hora, `housekeeping` diaria 03:00 UTC, `notices` diaria 15:00 UTC; `purge` no está programada (`PURGE_ENABLED=false`). Cada llamada usa `CRON_SECRET`.
- **Puerta de apertura:** `launchState()` ya no pasa a `open` solo porque exista cobro: exige también correo configurado con un remitente que **no** sea `@resend.dev`, sin lista de destinatarios restringida y con `CRON_SECRET` (`opsReady()`).
- **Topes de la beta gratuita:** `SIGNUP_MAX_ACCOUNTS` (alta → 403 `SIGNUP_CAPACITY`) y `STORAGE_GLOBAL_CAP_BYTES` (subida → `capacity_full`, con mensaje al usuario); en producción valen 20 cuentas y 900 MiB. El texto de precio lo declara («Beta con cupo limitado…»).
- Mensajes de error del registro cerrado/lleno visibles en el formulario.

## 3. Matriz de verificación
Estados: **verificado** (con qué) · **pendiente** · **bloqueado**.

| Función | Estado | Evidencia |
|---|---|---|
| Web pública en HTTPS (producción) | **Verificado** | `/`, `/ejemplo`, `/legal/*`, `/api/health` 200; HSTS; sin banner de pruebas; `robots.txt` permite lo público, `sitemap.xml` 7 URLs; `/dev/*` 404 |
| Prelanzamiento honesto | **Verificado** | Producción: `POST /api/auth/sign-up/email` → 403 `SIGNUP_CLOSED`; sin «Probar gratis» ni compra; el webhook sin firma → 401 |
| Registro desde el formulario real, inicio y cierre de sesión | **Verificado en sandbox (navegador real)** | Formulario → aviso de solicitud recibida → (verificación por mecanismo de prueba para un usuario ficticio) → inicio de sesión → panel → cerrar sesión → `/app` redirige a `/entrar` |
| Correo de verificación **real** por la cola | **Parcial** | Sandbox: el registro de `celsoivan2007@gmail.com` quedó `sent` (aceptado por Resend, intento 1, 0.33 s, por `after()` en Netlify). **Falta tu confirmación de que llegó y que abres el enlace** (la clave de Resend es solo de envío y no permite ver la entrega) |
| Recuperación de contraseña con correo real | **Pendiente** | Depende de lo anterior: tras verificar, usa «Olvidé mi contraseña» en el sandbox |
| Proyecto, subida JPEG/PNG/WebP, publicar, compartir | **Verificado** | Sandbox por navegador (PNG y JPEG desde el formulario) y por `ops:smoke` (3 formatos): 60/60 comprobaciones sobre HTTPS con Supabase real |
| Cliente en otro navegador (móvil): comentar, pedir cambios, aprobar la v2; historial sin mezclar versiones | **Verificado** | Sandbox, sesiones separadas (propietario 1440 px / revisor 390 px): cambios en la v1 con comentario, v2 publicada, aprobación de la v2; historial: comentó/solicitó cambios en la v1, publicó v2, aprobó la v2; aprobar la v1 obsoleta se rechaza (smoke) |
| Aislamiento entre cuentas, archivos privados, enlace revocado/expirado, acceso vencido, exportación, eliminación | **Verificado** | `ops:smoke` 60/60 sobre HTTPS: cookies `Secure`, HTTP→HTTPS, B no accede a lo de A, lectura anónima del bucket 400, API de datos anónima 401, bucket vacío tras eliminar |
| Datos y archivos en servicios externos privados | **Verificado** | Producción y sandbox usan Supabase (base + bucket privado); nada local |
| Tareas programadas | **Verificado en producción** | Registradas (`*/10 * * * *`) y ejecutadas por el planificador de Netlify: ticks de 16:30 a 17:01 UTC (`mail` en cada uno; `reconcile` a las 16:30 y 17:01; `uploads` a las 17:01; todos 200), contra la base de producción; `housekeeping` y `notices` (diarias) comprobadas con una llamada manual autenticada (200) y se ejecutan solas a las 03:00 y 15:00 UTC |
| Contratación MXN 249 con Mercado Pago sandbox (aprobado/rechazado, webhook, beneficio único, repetición) | **Pendiente (acción tuya)** | Sandbox listo; falta el secreto del webhook de pruebas y que completes el pago de prueba (sección 6.2). La lógica está probada con proveedor simulado y firma real (pruebas locales) y el endpoint responde 401 sin firma |
| Mercado Pago **live** y webhook productivo | **Bloqueado** | Sin credenciales live ni secreto productivo |
| Remitente verificado para clientes reales | **Bloqueado** | Sin dominio propio verificado en Resend (`onboarding@resend.dev` solo entrega a tu cuenta) |
| Datos comerciales (`BUSINESS_*`) | **Bloqueado** | Sin razón social, domicilio ni correo público; el pie y los textos legales lo muestran como pendiente |
| Operación comercial abierta | **No** | Ver sección 6 |
| Pruebas locales | **Verificadas** | lint y typecheck sin errores; `npm test` 332/332 (33 archivos); `npm run test:e2e` 48/48 |

## 4. Costos y límites de lo que está en uso (sin gasto)
- **Netlify Free:** 300 créditos al mes con límite duro (no se cobra; al agotarse el sitio deja de operar hasta el siguiente ciclo). Costos: **15 créditos por despliegue de producción** (los despliegues de sandbox/previews no cuentan), 10 créditos por GB-hora de funciones, 20 por GB de tráfico, 2 por 10 000 peticiones. Gasto de planificación estimado: unos 20 créditos/mes. Hasta ahora: 2 despliegues de producción (30 créditos). **Revisa el uso en Netlify → Usage**; evita redeploys innecesarios.
- Las variables del plan gratuito **no pueden ser «secretas»** (Netlify lo reserva a planes de pago): son visibles para la cuenta propietaria del equipo; no son públicas.
- **Supabase Free:** 2 proyectos (los dos en uso), 500 MB de base, **1 GB de archivos compartido**, pausa tras 1 semana sin actividad (los jobs cada 10 min la evitan) y **sin respaldos gestionados**. Respaldo propio: `npm run ops:backup` (instrucciones en ENTREGA §6).
- **Resend Free:** 3 000 correos/mes, 100/día; remitente actual solo a tu cuenta.
- **Capacidad:** la oferta dice «2 GB por cuenta»; la capacidad real compartida es ≈900 MiB, por eso existen los topes y el aviso de «beta con cupo limitado». Vender a muchos clientes exige pasar a un plan de pago de base/archivos (Supabase Pro, desde US$25/mes, documentación oficial del 3-oct-2026) — decisión tuya.

## 5. Archivos privados y variables (solo nombres)
Carpeta privada (fuera de Git, permisos 600/700): `…/outputs/configuracion-vistobueno.nosync/` — `supabase-pruebas.env`, `supabase-produccion.env`, `preparacion-pruebas.env`, `resend-pruebas.env`, `usuario-propietario-sandbox.env` (contraseña de tu cuenta en el sandbox), `con-entorno.py`, `con-produccion.py`, `subir-env-netlify.mjs`, `respaldos/`.
- **Producción (Netlify, contexto `production`):** `APP_ENV`, `APP_URL`, `DATABASE_URL` (`vb_app` por el pooler 6543), `DB_POOL_MAX`, `BETTER_AUTH_SECRET`, `STORAGE_DRIVER`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET`, `CRON_SECRET`, `PURGE_ENABLED`, `STORAGE_GLOBAL_CAP_BYTES`, `SIGNUP_MAX_ACCOUNTS`.
- **Faltan para abrir:** `MAIL_FROM` (remitente verificado) y `RESEND_API_KEY` (de ese dominio), `MP_MODE=live`, `PAYMENTS_PROVIDER`, `MP_ACCESS_TOKEN`, `MP_COLLECTOR_ID`, `MP_WEBHOOK_SECRET` (productivo), `BUSINESS_LEGAL_NAME`, `BUSINESS_CONTACT_EMAIL`, `BUSINESS_ADDRESS`, `BUSINESS_TAX_ID`/`BUSINESS_TAX_INCLUDED_PERCENT` según decisión. Nunca `MAIL_ALLOWED_RECIPIENTS` en producción (la configuración se rechaza).
- **Cómo se aplican** (sin pegar nada en el chat): escribe esas variables, una por línea `NOMBRE=valor`, en el archivo privado `produccion-extra.env` de esa carpeta; yo ejecuto `node subir-env-netlify.mjs` y el despliegue de producción. Para el sandbox, el secreto del webhook de pruebas va en `mercadopago-webhook-pruebas.env` (`MP_WEBHOOK_SECRET=…`).

## 6. Lo que necesito de ti, en un solo mensaje
1. **Correo de verdad (bloquea abrir el registro).** Hace falta un dominio tuyo. Si ya tienes uno: en **resend.com → Domains → Add Domain**, copia los registros DNS que te muestre a tu proveedor de dominio, espera «Verified», crea en **API Keys** una clave con permiso de envío para ese dominio y pon en `produccion-extra.env` `RESEND_API_KEY=` y `MAIL_FROM=VistoBueno <avisos@tu-dominio>`. Si **no** tienes dominio: necesito tu autorización de gasto concreta para comprar uno (el precio depende del registrador; no compro nada sin tu aprobación) o tu decisión de esperar. Un subdominio `netlify.app` no sirve: Resend exige controlar el DNS.
2. **Prueba de pago en sandbox (para cerrar la contratación sin dinero real).**
   a. En **mercadopago.com.mx/developers → Tus integraciones → VistoBueno → Webhooks → Configurar notificaciones → Modo de prueba**: URL `https://sandbox--vistobueno-pruebas.netlify.app/api/webhooks/mercadopago`, evento **Pagos (payment)**. Copia la **clave secreta** y guárdala en `mercadopago-webhook-pruebas.env` como `MP_WEBHOOK_SECRET=…`. Avísame y redespliego el sandbox.
   b. Entra a `https://sandbox--vistobueno-pruebas.netlify.app/entrar` con `celsoivan2007@gmail.com` (tras verificar el correo; contraseña en `usuario-propietario-sandbox.env` o la que fijes con «Olvidé mi contraseña»), ve a **Cuenta y pagos → Renovar 30 días** y paga con el **comprador de prueba** (`mercadopago-cuentas-prueba.json`) y una **tarjeta de prueba oficial**; repite con otra tarjeta para provocar un rechazo. Yo verifico en la base: beneficio de 30 días una sola vez, el rechazo sin acceso y que repetir la notificación no duplica.
3. **Mercado Pago live (para cobrar de verdad).** En **Tus integraciones → VistoBueno → Credenciales de producción** (puede pedirte completar datos del negocio): `MP_ACCESS_TOKEN`, `MP_COLLECTOR_ID` (ID de usuario vendedor) y `MP_MODE=live`; en **Webhooks → Modo productivo**: URL `https://vistobueno-pruebas.netlify.app/api/webhooks/mercadopago`, evento Pagos, y su clave secreta como `MP_WEBHOOK_SECRET`. Todo en `produccion-extra.env`. **No haré ningún cargo ni devolución real sin tu autorización específica de importe y medio.**
4. **Datos del responsable** en `produccion-extra.env`: `BUSINESS_LEGAL_NAME`, `BUSINESS_CONTACT_EMAIL`, `BUSINESS_ADDRESS`; `BUSINESS_TAX_ID` si aplica; y tu decisión sobre `BUSINESS_TAX_INCLUDED_PERCENT` (o no mostrar desglose), reembolsos, conservación y soporte.
5. **Capacidad:** acepta los topes actuales (20 cuentas, 900 MiB compartidos, declarados en la web) o autoriza pasar a un plan de pago. No toco los 2 GB por cuenta sin tu decisión.
6. **Confirma el correo:** debería haberte llegado «Confirma tu correo» (remitente `VistoBueno pruebas <onboarding@resend.dev>`; revisa spam). Dime si llegó y abre el enlace.

Con 1, 3 y 4 resueltos y 2 y 6 comprobados, yo ejecuto: actualizar variables de producción → despliegue → recorrido en producción con tu cuenta (registro con correo real, recuperación, subida, revisión, contratación sandbox ya verificada) → solo entonces la apertura (`launchState` pasa a `open` por sí solo).

## 7. Operación y recuperación (resumen)
- **Comprobar producción:** `GET /api/health`; logs de funciones: `netlify logs --function vb-jobs --since 1h` (y `___netlify-server-handler` para la app). Los trabajos devuelven contadores; `failed > 0` en `mail` = alerta (ver `outbound_mail`).
- **Desplegar:** `./scripts/netlify-prepare.sh` (una vez por instalación) y `netlify deploy --build --prod --context production`; sandbox: `netlify deploy --build --alias sandbox --context deploy-preview` (no gasta créditos). Compilar con `NEXT_DIST_DIR=.next-build.nosync`.
- **Reversión:** en Netlify → Deploys → «Publish deploy» del despliegue anterior (las migraciones son solo hacia delante; 0016 es compatible hacia atrás). Antes de migrar: `npm run ops:backup -- backup <dir>`.
- **Respaldo/restauración:** `npm run ops:backup -- backup|restore-check <dir>` (respaldo lógico de base + archivos y restauración comprobada en un clúster/carpeta temporales). Supabase Free no ofrece respaldos gestionados.
- **Soporte, reembolsos y pagos `needs_review`:** consultas de ENTREGA §6; las devoluciones se hacen en el panel de Mercado Pago.
- **Purga:** `PURGE_ENABLED=false` hasta validar un aviso real del ciclo correcto.
