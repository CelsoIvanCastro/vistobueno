# Correcciones de la revisión independiente — 2 de octubre de 2026

> **Seguimiento:** una segunda revisión independiente encontró 12 defectos más; su corrección está en [CORRECCIONES_REVISION_ACTUALIZADA_2026-10-02.md](CORRECCIONES_REVISION_ACTUALIZADA_2026-10-02.md). Las cifras de este informe (161 pruebas de dominio, 42 e2e) corresponden a esa primera ronda.

Origen: `REVISION_VISTOBUENO.md` (revisión independiente de la primera entrega, 9 defectos: 2 de severidad P1 y 7 de P2). La revisión original se conserva sin tocar, y también sus sondas de evidencia.

## 1. Estado real

- **9 de 9 defectos corregidos y verificados en local**, cada uno con una regresión que falla si se desactiva su corrección (comprobado una por una: 14 comprobaciones de mutación, ver sección 3). Además, una revisión final de Codex encontró **4 problemas residuales** (deadlock devolución↔alta de pieza, paginación del proveedor, subida tardía, lease de conciliación): los 4 se verificaron en el código, se corrigieron y tienen regresión (sección 10).
- **0 de 9 verificados contra proveedores externos.** No hubo pago aceptado por Mercado Pago, correo entregado, Supabase Storage, HTTPS desplegado ni tareas programadas. Lo local no equivale a «listo para clientes reales» (sección 10).
- Un hallazgo propio nuevo, encontrado en el navegador y ya corregido: la página «Cuenta» desbordaba horizontalmente a 375 px (la tabla de pagos ensanchaba el grid).
- Pendiente solo del propietario / externo: ver sección 10.

## 2. Matriz R1–R9

Estados: **CV** = corregido y verificado (en local, PostgreSQL real). «Ext.» = lo que queda sin comprobar fuera de local.

| ID | Sev. | Causa | Solución | Archivos principales | Pruebas | Resultado observado | Estado | Ext. |
|---|---|---|---|---|---|---|---|---|
| R1 | P1 | Un pago simulado conservaba permisos al pasar **la misma base** a producción: el acceso se calculaba sin considerar el origen del pago | La base **declara su entorno una sola vez** (`app_environment`, inmutable). Cada orden/pago guarda su procedencia (`provider`, `environment`, inmutable). Una vista `valid_access_periods` solo cuenta periodos permitidos para el entorno declarado y la usan SQL (`vb_tier`, límites) y TypeScript. Base sin declarar o con otro entorno → **falla cerrada** (503/`EnvironmentError`) antes de leer o escribir. Producción exige MP en modo `live`, y las órdenes sin procedencia clara quedan `unknown` (nunca ganan permisos) | `0004_environment_provenance.sql`, `server/dbenv.ts`, `server/env.ts`, `server/db.ts`, `server/billing.ts`, `server/payments.ts`, `scripts/migrate.ts`, `scripts/declare-env.ts` | `tests/environment.test.ts` (6), `tests/migrations.test.ts` (4), e2e `r-fixes` (instancia de producción sobre base de desarrollo → 503) | La misma base declarada `development` y arrancada como producción **no sirve nada**; pagos de prueba/dev/ambiguos no dan plan ni cuotas; el control positivo (orden `mercadopago`+`live`) sí | **CV** | Primer despliegue real: declarar con `db:declare-env` en una base nueva |
| R2 | P1 | Un aviso de purga anterior seguía valiendo tras renovar; un vencimiento posterior podía borrar sin aviso nuevo | Aviso **por ciclo de vencimiento** (`retention_cycles`, único por `(espacio, access_end)`). Solo cuenta la evidencia `provider_accepted`. La purga revalida bajo el bloqueo del espacio: acceso inactivo, gracia cumplida, ciclo del `access_end` actual, aviso aceptado ≥ 7 días. Avisos con arrendamiento (envío fuera de la transacción; el cierre revalida). Avisos heredados no se convierten en ciclos (se avisará de nuevo). `PURGE_ENABLED=false` por defecto | `0005_retention_cycles.sql`, `server/retention.ts`, `server/billing.ts` (`syncCycles` al conceder/revocar), `server/jobs.ts` | `tests/retention.test.ts` (8): aviso viejo→renovación→nuevo vencimiento no purga; aviso fallido/ausente conserva; pago repetido no reinicia; aviso en vuelo durante renovación; worker muerto; carrera purga↔renovación en ambos órdenes; interruptor apagado | Ninguna ruta borra sin aviso aceptado del ciclo vigente; la bandeja local o `stored` **no** cuenta como evidencia | **CV** | Correo real aceptado por proveedor |
| R3 | P2 | Una segunda solicitud de cambios perdía el comentario (deduplicaba por sesión+tipo) | Cada formulario lleva un `submission_id` propio (nuevo por cada render). `review_submissions` guarda hash del contenido: mismo id y mismo contenido = repetición idempotente; mismo id y contenido distinto = `409 submission_conflict` (el texto del revisor se conserva en la página de error); sin id = 400 | `0006_review_submissions.sql`, `server/review.ts` (`claimSubmission`), `app/review/act/[action]/route.ts`, `app/review/piezas/[id]/page.tsx` | `tests/review-submissions.test.ts` (6), e2e `r-fixes` (HTTP incl. conflicto), navegador | Dos cambios sucesivos con textos distintos quedan ambos guardados; un reintento idéntico no duplica; en el navegador cada recarga trae un id nuevo | **CV** | — |
| R4 | P2 | Aprobación aceptada tras archivar el proyecto (sin revalidar dentro de la escritura) y carreras entre flujos del propietario y del revisor | Orden de bloqueo común (`server/locks.ts`): orden → espacio → proyecto → enlace → pieza → hijos. Todo flujo de escritura del revisor revalida espacio/proyecto (archivado)/enlace/acceso **dentro** de la transacción. Los flujos del propietario (pieza, versión, borrador, proyecto, ejemplo, enlace) toman el mismo orden. Modos `share`/`update` sin escalar de uno a otro | `server/locks.ts`, `server/review.ts`, `server/pieces.ts`, `server/projects.ts` | `tests/review-race.test.ts` (7), `tests/lock-order.test.ts` (1), esperas deterministas sobre `pg_stat_activity` (sin dormir) | Archivar vs. decidir, borrar vs. comentar y revocar vs. decidir se resuelven en ambos órdenes sin interbloqueo ni escrituras después del archivado; devolución vs. alta de pieza (periodo siempre después del espacio; hallazgo de Codex) también; en el navegador la decisión posterior al archivo fue rechazada y la BD no recibió el comentario | **CV** | — |
| R5 | P2 | Un fallo al borrar una subida tardía dejaba un archivo privado huérfano | **Cola durable** `storage_deletions`: ninguna fila de `storage_objects` desaparece sin dejar, en la misma transacción, una tarea (trigger); los bytes se liberan solo cuando la tarea confirma el borrado. Reintentos con espera creciente y arrendamiento (`skip locked`), fallo permanente tras 12 intentos con evento de seguridad, reintento manual, estadísticas. Claves aleatorias no reutilizables. Si la subida termina **después** de que su tarea ya se procesó, la compensación registra su propia tarea antes de intentar borrar (hallazgo de Codex). La baja de cuenta usa la misma cola | `0007_storage_deletions.sql`, `server/files.ts`, `server/storage.ts`, `server/account.ts` | `tests/storage-queue.test.ts` (11) con almacenamiento que falla/tarda, más `tests/lifecycle.test.ts` | Fallos de borrado, subida cancelada, reserva abandonada y cuenta eliminada acaban con el archivo borrado o la tarea visible; nunca una fila perdida con el archivo vivo | **CV** (con disco local y dobles de fallo) | Driver Supabase Storage sin probar |
| R6 | P2 | Un pago aprobado posterior a un intento rechazado se quedaba sin acceso si perdía el webhook | Un intento rechazado/cancelado **ya no cambia el estado de la orden**: sigue abierta hasta `closes_at` (7 días; la preferencia de Checkout Pro expira entonces) y 7 días más de vigilancia, y luego pasa a `expired`. Botón «Revisar estado del pago» para órdenes consultables; la conciliación consulta las abiertas | `0008_reconcile_queue.sql`, `server/billing.ts`, `server/reconcile.ts`, `app/app/cuenta/page.tsx` | `tests/reconcile.test.ts` (11), e2e `r-fixes` (UI), navegador | **Navegador:** rechazo → orden «Abierta (sin pago aprobado)» → pago aprobado sin webhook → «Revisar estado» → plan activo hasta +30 días | **CV** | Estado real del pago en Mercado Pago |
| R7 | P2 | La conciliación miraba siempre las mismas 200 órdenes recientes (`order by created_at`) | Cola con `reconcile_next_at/attempts/lease_until/last_at/last_error`: presupuesto **100 llamadas por ejecución** (70 % órdenes sin resolver, 30 % vigilancia de aprobadas en 45 días; lo que sobra de un grupo pasa al otro), orden `(reconcile_next_at, id)`, arrendamiento 10 min, espera 15 min·2ⁿ ≤ 12 h, corte tras 5 fallos seguidos del proveedor, cierre `expired`. El arrendamiento se **renueva antes de cada orden** del lote (hallazgo de Codex) y la búsqueda del proveedor se **pagina** (50 por página, hasta 20 páginas; si se supera el tope falla visible con `mp_search_truncated`). El informe devuelve `queue` (pendientes vencidas, antigüedad de la más vieja) | `0008_reconcile_queue.sql`, `server/reconcile.ts`, `lib/limits.ts` (`OPS`) | `tests/reconcile.test.ts` (16): más de 200 órdenes avanzan todas, hambruna imposible, workers concurrentes sin doble consulta, corte del proveedor, renovación de lease en lotes largos, paginación (incluido el SDK simulado) | Ninguna orden queda fuera del avance: con 250 órdenes se recorren en pasadas sucesivas | **CV** | Rendimiento y límites de la API real |
| R8 | P2 | Borrar las piezas de ejemplo permitía eludir la cuota acumulada | La excepción del ejemplo se **eliminó**: todas las piezas cuentan. `projects.is_example` inmutable; el ejemplo se crea completo o no se crea (una transacción). Lo ya creado se deja intacto | `0009_example_quota.sql`, `server/projects.ts` | `tests/limits.test.ts` (R8) | Borrar y recrear ejemplos no devuelve cupo; el ejemplo respeta el límite | **CV** | — |
| R9 | P2 | El registro confirmaba éxito aunque fallara el correo de verificación | **Cola durable** `outbound_mail` (verificación y recuperación): el registro responde con un texto neutral y honesto («recibimos tu solicitud… no podemos confirmar desde aquí que haya llegado»); worker con arrendamiento, ≤ 5 intentos, 1/2/4/8 min; máx. 3 por hora por destinatario y tipo (uniforme, sin enumeración); estados `sent`/`stored`/`failed`/`expired` (solo `sent` = aceptado por el proveedor); el cuerpo se borra al terminar. Página `/reenviar`. Los formularios solo muestran éxito con 2xx y JSON válido, y manejan 429, 5xx y respuestas inesperadas | `0010_mail_queue.sql`, `server/mail.ts`, `server/mail-outbox.ts`, `server/auth.ts`, `components/auth-forms.tsx`, `app/reenviar` | `tests/mail.test.ts` (7), e2e `r-fixes` (proveedor falso con 503, uniformidad, reenvío, 429) | Con el proveedor caído la fila queda `pending/http_503` y se envía al recuperarse; en el navegador los mensajes fueron honestos en red caída, 200 con HTML y 429 real | **CV** (con proveedor de correo falso local) | Entrega real a un destinatario autorizado |

## 3. Comprobaciones de mutación

Para cada regresión se desactivó temporalmente su corrección y se comprobó que la prueba **falla**: R1 (guarda de entorno, procedencia en TS y en SQL vía el archivo de migración), R2, R3, R4, R5 (trigger), R7, R8 y R9. Total 10/10 en la ronda principal, más 4/4 sobre los arreglos posteriores a la revisión de Codex (orden de bloqueo devolución/pieza: con el orden anterior la prueba falla con `deadlock detected`; renovación de lease; tarea de subida tardía; paginación). Después se restauró el código y las pruebas volvieron a pasar. Esto demuestra que las pruebas detectan la regresión; no equivale a una revisión independiente.

## 4. Comandos y resultados (sobre la versión final)

| Comando | Resultado |
|---|---|
| `npm test` | **19 archivos, 161/161** (dos ejecuciones seguidas). PostgreSQL 17 real temporal (embedded-postgres). Sin advertencias |
| `npm run test:e2e` | **4 archivos, 42/42** (build + `next start` en dos instancias: desarrollo y «producción local»; proveedor de correo falso local). Sin advertencias |
| `npm run lint` | 0 problemas |
| `npm run typecheck` | 0 errores |
| `npm run build` | Código 0, **0 advertencias** |
| `npm audit --omit=dev` | 0 vulnerabilidades |

Desglose de `npm test`: billing 18, config 4, contrast 20, db 4, environment 6, isolation 1, lifecycle 6, limits 9, lock-order 1, mail 7, migrations 4, reconcile 16, retention 8, review 15, review-race 7, review-submissions 6, static 5, storage-queue 11, uploads 13. e2e: a11y 3, auth 13, flow 18, r-fixes 8.

**Qué es PostgreSQL real y qué es un doble.** *PostgreSQL real:* todas las pruebas de esquema, triggers, bloqueos, carreras, migraciones y colas. *Dobles locales:* proveedor de correo (HTTP falso en un puerto local y transporte inyectado), almacenamiento con fallos inyectados, proveedor de pagos (simulador con firma de webhook real del esquema de Mercado Pago). *Proveedores externos:* ninguno se ejercitó.

**Fallos y bloqueos relevantes durante el trabajo (todos resueltos):** (1) `closes_at`/`reconcile_next_at` `NOT NULL` rompían inserciones directas → defaults en BD; (2) las funciones nuevas eran ejecutables por `anon`/`authenticated` por el `EXECUTE` implícito de `PUBLIC` → se revoca por defecto y cada migración termina con `vb_lock_functions()` (cubierto por `tests/db.test.ts`); (3) un `FOR UPDATE` sobre una vista con `JOIN` no es válido → el trigger elige el periodo en la vista y bloquea la fila de la tabla; (4) mezcla de reloj de la BD con el controlado de las pruebas dio una intermitencia por truncado de milisegundos → toda comparación de vencimiento de las colas usa `vb_now()`; (5) una prueba de lease intermitente era del propio test (`UPDATE … RETURNING` no garantiza el orden del lote) → se sigue la orden realmente consultada y se repitió 8/8; (5b) advertencia de `pg` («client.query() while already executing») por `Promise.all` dentro de una instantánea → consultas secuenciales + prueba de regresión; (6) una prueba estática detectó el host ficticio `interno.invalid` (base para normalizar rutas relativas en redirecciones) → permitido con su motivo; (7) iCloud creó copias « 2»/« 3» en `.next` → `.next.nosync` y `.data.nosync`.

**No se ejecutó:** pago de prueba en Mercado Pago, correo real, Supabase, despliegue/HTTPS, tareas programadas, prueba de carga, Safari/Firefox, lector de pantalla.

## 5. Instalación limpia y actualización

(`tests/migrations.test.ts`, 4 pruebas, PostgreSQL real)

- **Instalación limpia:** aplica 0001–0010 en orden, declara `development` solo si la base está vacía y es idempotente (segunda ejecución: 0 pendientes).
- **Actualización desde 0003** con usuarios, proyectos, versiones, decisiones, pagos y archivos heredados: no se pierde ninguna fila (los conteos coinciden antes y después). Aplica 0004–0010.
  - Órdenes/pagos heredados: `provider='mercadopago'` solo si la orden era `live` **y** todos sus pagos fueron `live_mode`; el resto queda `unknown` y no concede permisos en producción. No se promueve nada por lo que digan las variables actuales.
  - Base con datos: **no se autodeclara**; hay que usar el procedimiento de la sección 6. Hasta entonces la app no la usa (falla cerrada).
  - Avisos de purga heredados (`workspaces.retention_notice_at`) se ignoran: se avisará de nuevo por ciclo.
  - Archivos `pending_delete` heredados pasan a la cola con sus bytes (siguen contados hasta confirmarse el borrado).
  - Órdenes heredadas `rejected`/`cancelled` aún dentro de la ventana vuelven a ser consultables; las ya vencidas no se reabren.
  - Piezas de ejemplo heredadas exentas se dejan como están; las nuevas cuentan.
- **Transición a producción:** la declaración `production` se rechaza con órdenes de prueba/desconocidas, tabla del simulador o usuarios sin revisar; entonces se declara y TS+SQL aplican la procedencia.
- **Recuperación:** una migración fallida se revierte entera (DDL transaccional) y se reanuda al corregir. No hay migraciones hacia atrás (rollback = restaurar respaldo).
- **Incompatibilidad operativa:** toda instalación existente debe correr `npm run db:migrate` y luego declarar su entorno; sin eso devuelve 503.

## 6. Modelo de entorno de pagos y declaración

- `app_environment` (una fila, inmutable; `vb_app` solo lee) la escribe únicamente `scripts/migrate.ts` (base de desarrollo nueva y vacía) o:
  ```bash
  npm run db:declare-env -- <development|production> --confirm [--existing-data-reviewed]
  ```
  Nunca sobrescribe. Recomendado: **una base de producción nueva y vacía**.
- `src/server/dbenv.ts` verifica la declaración contra `APP_ENV` en cada consulta/transacción/instantánea y en la ruta de autenticación; solo se cachea el éxito.
- `vb_order_allowed(provider, environment)`: producción = `mercadopago` + `live`; desarrollo = entorno `test`; sin declarar = falso. La vista `valid_access_periods` (security_invoker) aplica la regla en SQL y TS.
- Herramientas de desarrollo (simulador, bandeja `/dev/outbox`, `PAYMENTS_PROVIDER=dev`): solo con `APP_ENV` ≠ production **y** `APP_URL` en localhost. Cookies `Secure` = `APP_URL` https.
- En producción `paymentsEnabled()` exige `MP_MODE=live`, datos del responsable y credenciales.

## 7. Conciliación, avisos/purga, cola de eliminación y correo

**Conciliación** (`npm run jobs -- reconcile` o `/api/jobs/reconcile`): ver R6/R7. Avance medible en el informe de cada ejecución: `{budget, claimed, reviewed, resolved, expired, failed, deferred, queue:{unresolvedDue, watchDue, oldestDueMinutes}}`. Una orden abierta se consulta aunque sea vieja; las cerradas se vigilan según la política propia de 45 días para devoluciones (no es un plazo del proveedor).

**Avisos y purga:** `jobs notices` reclama ciclos pendientes con arrendamiento, envía fuera de la transacción y cierra bajo el bloqueo del espacio (si el ciclo cambió mientras tanto, queda obsoleto). Reintentos hasta 8. `jobs purge` requiere `PURGE_ENABLED=true` y revalida todo bajo bloqueo; devuelve el motivo de cada candidato omitido y deja `purge_skipped` en eventos de seguridad. Mientras el correo real no esté comprobado no hay evidencia aceptada y **no se purga**.

**Cola de eliminación:** `jobs uploads` (diario en `vercel.json`) da de baja reservas abandonadas (30 min) y procesa tareas vencidas; `jobs storage-retry` devuelve a la cola las fallidas tras corregir la causa. Observación: `deletionQueueStats` (pendientes, vencidas, fallidas, antigüedad) en el resultado del job y evento `storage_delete_failed_permanent`.

**Correo:** el registro y la recuperación encolan (fila con el cuerpo, que **contiene el enlace de un solo uso**) y hacen un intento inmediato dentro de la misma petición (`after()` de Next); el resto es del worker `jobs mail` (arrendamiento, 5 intentos, 1/2/4/8 min). El cuerpo se borra al terminar (`sent`/`stored`/`failed`/`expired`) y las filas terminadas se limpian en `housekeeping`.

**Cómo arrancan y se autentican las tareas.** Por CLI: `npm run jobs -- <nombre>` (**requiere las mismas variables de entorno que la app**; sin las de correo guarda en la bandeja local y el estado queda `stored`, no `sent`; se observó en las pruebas del navegador). Por HTTP: `GET|POST /api/jobs/<nombre>` con `Authorization: Bearer <CRON_SECRET>` (comparación en tiempo constante; sin `CRON_SECRET` la ruta no existe; un intento no autorizado deja `job_denied`). Nombres: `uploads`, `storage-retry`, `reconcile`, `notices`, `purge`, `mail`, `housekeeping`. `vercel.json` programa `uploads`, `housekeeping`, `reconcile`, `notices` y `purge` una vez al día. **`mail` no está en `vercel.json` a propósito:** los enlaces de recuperación duran 1 hora, así que reintentar cada día sería inútil; necesita un planificador que pueda ejecutarse cada pocos minutos (cron externo contra `/api/jobs/mail`, o el plan del alojamiento si lo permite; **no verifiqué los límites de frecuencia de cron de Vercel por plan**). Sin ese planificador solo ocurre el intento inmediato por petición.

## 8. Comprobación visual y de teclado (navegador integrado) y sus límites

Hecho (navegador integrado, escritorio y viewport emulado de 375 px; dos «navegadores» con cookies separadas: `localhost` propietaria y `127.0.0.1` clienta):
- Registro con proveedor de correo caído (mensaje honesto, fila `pending/http_503`), reenvío con Enter, recuperación en red caída / cuerpo 200 no JSON / 429 real, verificación por el enlace entregado y entrada.
- Flujo propietaria→clienta: proyecto, pieza, publicación, enlace, dos solicitudes de cambio con comentarios distintos (ambos conservados), versión 2 aprobada, **archivado** y rechazo de la decisión posterior (la clienta cae en «Enlace no disponible»; la BD sin escritura nueva).
- Pago rechazado → orden abierta → aprobado sin webhook → «Revisar estado del pago» → plan activo.
- Teclado: orden de Tab, anillo de foco 3 px (`:focus-visible`) en enlaces y botones, envío con Enter, regiones de estado (`aria-live`/`role=alert`), etiquetas de todos los campos, `autocomplete` presente, un `h1` por página.
- Móvil 375 px: sin desbordamiento horizontal en inicio, proyecto, pieza, soporte, cuenta, registro, entrar, recuperar y reenviar. **Se encontró y corrigió** el desborde de «Cuenta» (`grid-cols-1`); además la tabla de pagos con scroll interno es una región enfocable con nombre.

Límites: un solo motor (Chromium del panel; no Safari ni Firefox), sin lector de pantalla, sin auditoría automática de contraste sobre cada página renderizada (los 20 pares de contraste se calculan en `tests/contrast.test.ts`), sin prueba táctil real (emulación de viewport).

## 9. Advertencias de compilación

- **5 advertencias de trazado de Turbopack** en `mail.ts` (acceso dinámico a `fs`) → eliminadas aislando la bandeja local en `server/mail-outbox.ts` con `/*turbopackIgnore: true*/` en las rutas de datos de ejecución. `npm run build`: 0 advertencias.
- **Advertencia de `pg`** (`client.query()` mientras otra consulta se ejecuta) → corregida (consultas secuenciales en las instantáneas) y con una regresión.
- Pruebas de dominio y e2e: 0 advertencias.

## 10. Revisión de Codex

**Una sola revisión final, de solo lectura y concentrada** (diff y regresiones de pagos/entorno, purga y concurrencia; sin secretos ni historial). Codex CLI 0.159 respondió de verdad (≈5 min, tarea en segundo plano). Fue **revisión estática: no ejecutó pruebas ni servicios**; las ejecuté yo. No es una certificación.

**Sin hallazgos en:** barreras `app_environment` / `vb_order_allowed` / `valid_access_periods`; autorización de purga (acceso, renovación, ciclo vigente, `provider_accepted` + 7 días); archivar↔decidir, borrar↔comentar, cuotas y idempotencia/conflicto de `claimSubmission`; los rechazos/cancelaciones conservan abierta la orden.

**4 hallazgos de severidad media. Los 4 los verifiqué leyendo el código, los corregí y tienen regresión que falla sin la corrección:**

| # | Hallazgo | ¿Real? | Corrección | Prueba |
|---|---|---|---|---|
| 1 | R7: `findByReference` ignoraba `paging`; un pago aprobado con webhook perdido detrás de muchos intentos recientes no se veía y la orden podía expirar | Sí (el SDK devuelve resultados paginados) | `collectPages`: recorre todas las páginas con `total`/página vacía; si supera 20 páginas de 50 falla visible (`mp_search_truncated`) en vez de ignorar | `tests/reconcile.test.ts`: colector, tope, SDK simulado (50+50+20) y escenario «aprobado detrás de 119 intentos» |
| 2 | R5: si la tarea original se procesaba antes de que terminara una subida tardía y fallaba la compensación, el archivo quedaba sin tarea ni bytes (Codex: condicional, no reproducido) | Sí; **lo reproduje** con una prueba | La compensación registra su propia tarea (`late_upload`, 0 bytes) antes de intentar borrar y la retira si el borrado se confirma | `tests/storage-queue.test.ts` (2 pruebas nuevas) |
| 3 | R4: devolución bloqueaba periodo→espacio y la alta de pieza (trigger de cuota) espacio→periodo: deadlock `40P01` posible | Sí; **reproducido** de forma determinista (cola FIFO de bloqueos) | `revokePeriod` lee el periodo sin bloquear, bloquea el espacio y entonces bloquea/revalida el periodo; orden documentado en `locks.ts` | `tests/lock-order.test.ts` (con el orden anterior falla: `deadlock detected`) |
| 4 | R7: el lease de 10 min podía vencer con 100 órdenes en un lote y otro worker reclamarlas (duplica consultas, no periodos) | Sí, aunque con efecto acotado (cada llamada tiene tope de 8 s y `applyPayment` es idempotente) | Se renueva el lease de las órdenes restantes antes de cada orden (solo si siguen siendo nuestras) | `tests/reconcile.test.ts` (reloj controlado; sin renovación falla) |

**Sin segunda ronda:** el encargo permite una sola revisión, así que estas 4 correcciones están cubiertas **solo por mis pruebas**, no por una verificación de Codex.

## 11. RLS: sin afirmar más de lo cierto

Las políticas de `vb_app` son `using (true)`: **el aislamiento entre cuentas lo hacen las consultas del servidor** (cada una filtra por el espacio del propietario o por el enlace del revisor) y está probado con dos cuentas en dominio y HTTP. RLS sirve para impedir el acceso de `anon`/`authenticated`, no es una defensa por usuario. Las nuevas tablas (`app_environment`, `retention_cycles`, `review_submissions`, `storage_deletions`, `outbound_mail`) siguen el mismo esquema de privilegios, y `tests/db.test.ts` lo comprueba para ambos roles.

## 12. Actualización de las 40 filas A01–B20

Estados reales tras las correcciones. «Sin cambio» = no se repitió la auditoría; el cambio de código no la toca.

| ID | Estado | Cambio |
|---|---|---|
| A01 | Borrador (sin cambio) | Pendiente: responsable, proveedores/país, ARCO, revisión legal |
| A02 | Borrador (sin cambio) | — |
| A03 | Implementado + probado local | La orden puede estar «Abierta», «Cerrada sin pago» o con intentos rechazados; la solicitud de reembolso sigue siendo solo de órdenes aprobadas |
| A04 | Verificado (sin cambio) | — |
| A05 | N/A justificado (sin cambio) | — |
| A06 | Verificado | Formularios de autenticación modificados; e2e de consentimientos en verde |
| A07 | Verificado | Nota: una fila de correo pendiente contiene el enlace de un solo uso hasta enviarse o expirar (el cuerpo se borra al terminar) |
| A08 | Verificado | `npm audit --omit=dev`: 0 vulnerabilidades (re-ejecutado) |
| A09 | Implementado | Textos neutrales/honestos del registro y recuperación (no se promete entrega) |
| A10 | Verificado (sin cambio) | — |
| A11 | Verificado (sin cambio) | — |
| A12 | Verificado (sin cambio) | «No podemos confirmar desde aquí que haya llegado» evita una afirmación sin respaldo |
| A13 | Verificado (sin cambio) | — |
| A14 | Verificado por cálculo (sin cambio) | No se re-midió |
| A15 | **Parcial** (ampliado) | Teclado y foco comprobados además en cuenta, registro, entrar, recuperar, reenviar; tabla con región enfocable. Sigue sin lector de pantalla ni otros navegadores |
| A16 | Verificado | En producción el cobro exige además `MP_MODE=live` |
| A17 | Implementado (sin cambio) | — |
| A18 | N/A justificado | Los correos siguen siendo transaccionales (verificación, recuperación, aviso de retención, soporte) |
| A19 | Verificado (sin cambio) | — |
| A20 | Implementado + probado local | El borrado de cuenta usa la cola de eliminación (reintentable, observable) |
| B01 | Lógica verificada (sin cambio) | Sin HTTPS desplegado |
| B02 | Verificado | En desarrollo el origen también se acepta si coincide con el `Host` (permite 127.0.0.1); la instancia de producción no cambia |
| B03 | Verificado (sin cambio) | — |
| B04 | Verificado | Ver A07 |
| B05 | Verificado (reforzado) | Uniformidad también con la cola de correo y el límite de 3 por hora (e2e) |
| B06 | Verificado (sin cambio) | — |
| B07 | Verificado con simulador | Comprobaciones extra de procedencia (`order_environment`, `order_provider`); conciliación acotada. **No** con Mercado Pago |
| B08 | Verificado (sin cambio) | — |
| B09 | N/A justificado | — |
| B10 | N/A justificado | Esta ronda: una sola revisión final de Codex (sección 10) |
| B11 | Verificado (sin cambio) | — |
| B12 | Verificado | Límite de recuperación por destinatario ahora en la cola; 429 con `X-Retry-After` y mensaje en el formulario |
| B13 | Verificado (sin cambio) | — |
| B14 | Verificado (sin cambio) | — |
| B15 | Verificado (sin cambio) | — |
| B16 | Verificado | Herramientas `/dev/*` solo en desarrollo y localhost |
| B17 | Verificado (sin cambio) | — |
| B18 | Verificado | Nuevos eventos: `storage_delete_failed_permanent`, `purge_skipped`; limpieza de colas en `housekeeping` (no programada con frecuencia propia) |
| B19 | **Parcial** | `Secure` ahora depende de `APP_URL` https; no verificable sin despliegue |
| B20 | Verificado | Nuevas tablas, vista y funciones con privilegios mínimos; `app_environment` de solo lectura para `vb_app`. Límite RLS: sección 11 |

## 13. Lo que sigue exigiendo comprobación externa antes de aceptar clientes reales

El software corregido en local **no** está listo para aceptar clientes. Con las variables por nombre (sin valores):

1. **Mercado Pago (Checkout Pro):** con credenciales de prueba (`MP_MODE`, `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `MP_COLLECTOR_ID`) registrar `https://<dominio>/api/webhooks/mercadopago`, y comprobar un pago aprobado, uno rechazado seguido de uno aprobado, y una devolución (si la cuenta de prueba lo permite) con la notificación **auténtica** y el estado consultado en el servidor. Una firma creada localmente no acredita la integración.
2. **Correo:** `RESEND_API_KEY`, `MAIL_FROM` (dominio verificado). Registrar un correo de verificación y uno de recuperación a un destinatario autorizado, apagar el proveedor y comprobar el reintento. Programar `jobs mail` cada pocos minutos.
3. **Almacenamiento remoto:** `STORAGE_DRIVER=supabase`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET` (privado). Subir, descargar autorizado, borrar y forzar un fallo para ver el reintento.
4. **Entorno:** base de producción nueva; `npm run db:migrate` con `MIGRATE_DATABASE_URL`; `npm run db:declare-env -- production --confirm`; comprobar HTTPS, HSTS, cookies `Secure` y que `/dev/*` responda 404.
5. **Tareas:** `CRON_SECRET`; programar `uploads`, `reconcile`, `notices`, `housekeeping` y `mail`; comprobar `notices` antes de poner `PURGE_ENABLED=true`.
6. **Respaldo y restauración** del proveedor elegido.
7. **Decisiones del propietario:** datos del responsable (`BUSINESS_*`), tratamiento de impuestos, política de reembolsos, plazo contable y de retención, revisión legal. No declaro cumplimiento legal.

Este trabajo no autoriza publicar ni vender, y el entorno simulado no se trata como producción.
