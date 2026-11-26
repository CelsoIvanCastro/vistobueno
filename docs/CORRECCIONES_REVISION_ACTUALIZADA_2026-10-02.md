# Correcciones de la segunda revisión independiente — 2 de octubre de 2026

> **Seguimiento:** una tercera revisión dejó 5 hallazgos más (G01–G05, parciales de F02/F04/F06 y el envoltorio de pruebas); su corrección está en [CORRECCIONES_RONDA3.md](CORRECCIONES_RONDA3.md). Las cifras de este informe (175 pruebas de dominio, 46 e2e) corresponden a la segunda ronda.

Origen: `REVISION_VISTOBUENO_ACTUALIZADO.md` (revisión independiente del estado posterior a la primera ronda: 12 defectos reproducibles, 1 P1, 9 P2, 2 P3). Continúa a [CORRECCIONES_REVISION_2026-10-02.md](CORRECCIONES_REVISION_2026-10-02.md); las dos revisiones originales se conservan sin tocar.

## 1. Estado real

- **12 de 12 defectos corregidos y verificados en local**, cada uno con una regresión que **falla si se desactiva su corrección** (12/12 comprobaciones de mutación, sección 3). Los 12 los verifiqué primero leyendo el código; ninguno resultó inexistente.
- **0 verificados contra proveedores externos** (Mercado Pago, correo real, Supabase, HTTPS): lo local no equivale a «listo para vender» (sección 8).
- Hallazgo propio adicional, corregido: **`npm test` y `npm run test:e2e` devolvían código de salida 0 aunque hubiera pruebas fallidas** (el hook de salida de `embedded-postgres` fuerza `process.exit(0)`). Mis conteos anteriores los leí del resumen de vitest, así que siguen siendo válidos, pero no servían como puerta de CI. Ahora hay un envoltorio (`scripts/run-vitest.mjs`) que decide el código según el resultado real (comprobado: con una prueba fallida a propósito sale 1; sin fallos, 0).
- Esta ronda **no usó Codex** (no se pidió) y **no repitió la verificación en navegador real**: la cobertura de interfaz es por HTTP real (HTML) en e2e. El rótulo del formulario del revisor cambió y no se vio renderizado.

## 2. Matriz F01–F12

«CV» = corregido y verificado (en local, PostgreSQL real). Todas las pruebas están en `tests/`.

| ID | Sev. | Causa (verificada) | Solución | Archivos | Pruebas | Estado |
|---|---|---|---|---|---|---|
| F01 | P1 | En desarrollo `MP_MODE=live` + credenciales dejaba `paymentsEnabled()` en true y creaba una orden live que la base `development` luego rechazaba por procedencia (cobro real sin acceso) | `MP_MODE=live` solo existe con `APP_ENV=production`: en desarrollo la configuración se rechaza al validar (la app ni arranca), así ningún camino llega a crear un checkout | `server/env.ts`, `.env.example` | `config.test.ts` (desarrollo+live con y sin credenciales, preview https; control positivo con `test`) | **CV** |
| F02 | P2 | `pieces.title` es compartido por todas las versiones: editar el título de un borrador lo mostraba al revisor junto a la aprobación anterior | **El título es parte de la versión** (columna `piece_versions.title`, migración 0011). El revisor lee el de la versión PUBLICADA; cambiar solo el título crea un borrador nuevo; descartar restaura el título de trabajo; el ejemplo y la exportación incluyen el título | `0011_version_title.sql`, `server/pieces.ts`, `server/review.ts`, `server/projects.ts`, `server/account.ts` | `review.test.ts` (3), `migrations.test.ts`, e2e `r-fixes` (lista y detalle reales) | **CV** (legado: ver sección 6) |
| F03 | P2 | `reviewerDecide` solo leía el comentario si la decisión era `changes_requested` | El comentario es opcional al aprobar y se guarda **en la misma transacción** y dentro de la identidad idempotente (mismo id + otro texto = `submission_conflict`); para solicitar cambios sigue siendo obligatorio. Rótulo del formulario actualizado | `server/review.ts`, `app/review/piezas/[id]/page.tsx` | `review-submissions.test.ts` (2), e2e (formulario real → pantalla del propietario) | **CV** |
| F04 | P2 | Variante de R5: el PUT escribe el archivo pero su respuesta falla DESPUÉS de que la tarea original ya terminó; la rama de error borraba una reserva inexistente y no dejaba tarea | Se garantiza una tarea de borrado para la clave (`upload_failed_unconfirmed`, 0 bytes, con la espera de subida en vuelo) tras el fallo, sin duplicar la existente | `server/files.ts` | `storage-queue.test.ts` (reproduce archivo=1, objetos=0, tareas=0 antes; ahora hay tarea y el archivo se elimina) | **CV** |
| F05 | P2 | `COUNT` e `INSERT` del tope 3/h por destinatario eran consultas independientes | Reserva atómica: una transacción con `pg_advisory_xact_lock` por (tipo, destinatario) cuenta e inserta | `server/mail.ts` | `mail.test.ts`: 4 rondas de 20 solicitudes simultáneas → exactamente 3 por ronda (sin el bloqueo: 4–11) | **CV** |
| F06 | P2 | Borrar la cuenta no cancelaba `outbound_mail` | `deleteAccount` expira los correos pendientes/en envío de esa dirección y borra su cuerpo (con el enlace); el worker comprueba el estado justo antes de enviar | `server/account.ts`, `server/mail.ts` | `mail.test.ts` (no se envía tras borrar; el correo de otra persona sí) | **CV** (límite: sección 6) |
| F07 | P2 | La visita de retorno `/app/cuenta?orden=…` llamaba a `reconcileOrder` sin el tope de 30/h del botón | El tope vive en el servicio compartido `reconcileOwnOrder` (clave por espacio) y la página usa ese servicio; el rechazo ocurre antes de llamar al proveedor y la pantalla lo informa | `server/billing.ts`, `server/actions.ts`, `app/app/cuenta/page.tsx` | `reconcile.test.ts` (31.ª falla, 30 llamadas) y e2e HTTP: 35 visitas + botón → 30 eventos (antes 35) | **CV** |
| F08 | P2 | Renovar y devolver dejaba obsoleto el ciclo del vencimiento original y la unicidad `(espacio, access_end)` impedía un aviso nuevo | Al re-registrar el mismo vencimiento, un ciclo `obsolete` se **reinicia** (evidencia anterior borrada, intentos a cero, plazo nuevo); un envío en vuelo con el token anterior no puede cerrarlo | `server/retention.ts` | `retention.test.ts` (aviso día 31 → renovar → devolver → aviso nuevo día 50 → no se purga antes de 7 días; sí después) | **CV** |
| F09 | P2 | `jobs purge` aplicaba `LIMIT 200` antes de mirar el aviso: 200 espacios no purgables bloqueaban a los siguientes | El límite se aplica solo a los **elegibles** (ciclo vigente `sent` con plazo cumplido), del más antiguo al nuevo; `purgeWorkspace` sigue revalidando bajo bloqueo; los no elegibles se informan por motivo | `server/jobs.ts` | `retention.test.ts`: 605 espacios (600 con aviso fallido) → los 5 elegibles se purgan en la 1.ª ejecución; la 2.ª es idempotente | **CV** |
| F10 | P2 | Las 9 consultas de exportación usaban conexiones/instantáneas distintas | Todo el contenido se lee en **una instantánea** `repeatable read` (consultas en serie) | `server/account.ts` | `lifecycle.test.ts`: un proyecto borrado a mitad de la lectura → el JSON sigue siendo un estado real (proyecto, pieza y versión) | **CV** |
| F11 | P3 | Un envío cuyo 5.º intento murió quedaba `sending` con lease vencido hasta expirar | Se cierran explícitamente como `failed` (`attempts_exhausted`), sin cuerpo, contados en el reporte y con evento de seguridad | `server/mail.ts` | `mail.test.ts` (sin llamar al proveedor; idempotente) | **CV** |
| F12 | P3 | El texto del ejemplo decía «no cuenta en tus límites» pero consume 2 piezas y bytes | Texto veraz: no es proyecto activo, sus 2 piezas cuentan en el cupo, sus imágenes ocupan almacenamiento y borrarlo no devuelve el cupo (no se reabre la exención de R8) | `app/app/page.tsx` | e2e: el texto y los contadores reales («2 de 20», 2 piezas) coinciden | **CV** |

## 3. Comprobaciones de mutación

Para cada hallazgo se desactivó su corrección y se comprobó que la prueba **falla**: F01 (validación), F02 (título público), F03 (comentario al aprobar), F04 (tarea de respaldo), F05 (bloqueo; reforzado tras detectar que la carrera solo aparece con el pool caliente), F06 (cancelación), F07 (tope), F08 (reinicio de ciclo), F09 (selección; ampliado a 605 espacios porque con 205 la prueba solo detectaba el código anterior en una parte de las ejecuciones: observado 1 de 3), F10 (instantánea), F11 (cierre explícito) y F12 (texto, por e2e). 12/12. Después se restauró el código. Esto prueba que las regresiones detectan el defecto; no es una revisión independiente.

## 4. Comandos y resultados (versión final)

| Comando | Resultado |
|---|---|
| `npm run lint` · `npm run typecheck` | código 0 |
| `npm test` | **19 archivos, 175/175**, código 0, dos ejecuciones seguidas; PostgreSQL 17 real temporal |
| `npm run test:e2e` | **4 archivos, 46/46**, código 0 (build + `next start`) |
| `npm run build` (dentro de `test:e2e`) | sin advertencias |
| `npm audit --omit=dev` | 0 vulnerabilidades |

Desglose de `npm test`: billing 18, config 5, contrast 20, db 4, environment 6, isolation 1, lifecycle 7, limits 9, lock-order 1, mail 10, migrations 4, reconcile 17, retention 10, review 18, review-race 7, review-submissions 8, static 5, storage-queue 12, uploads 13. e2e: a11y 3, auth 13, flow 18, r-fixes 12.

**Real vs doble:** esquema, triggers, bloqueos, carreras, colas y migraciones sobre PostgreSQL real; dobles locales para correo (transporte inyectado), almacenamiento (fallos inyectados), pagos (simulador y SDK simulado). Ningún proveedor externo.

**Fallos de mis propias pruebas durante el trabajo (resueltos):** el cálculo de `access_end` en la preparación masiva de F09 (usaba `now()` en dos sentencias); una aserción de F06 afectada por la cola compartida; la fecha del evento de devolución en F08 (debe ser posterior al aprobado real); la expresión regular de F12 (el HTML separa etiqueta y valor); el detector de mutaciones inicial que marcaba «no detectado» por mirar mal el código de salida (y condujo a descubrir el defecto del código de salida de vitest).

## 5. Migración 0011 (instalación limpia y actualización)

`tests/migrations.test.ts` (4 pruebas) cubre 0001–0011 en base limpia y la actualización desde 0003 con datos heredados: no se pierde ninguna fila; las versiones publicadas siguen siendo inmutables (el relleno desactiva los triggers de usuario solo dentro de la migración, que es transaccional).

## 6. Límites, decisiones y datos heredados

- **Títulos heredados (F02):** en piezas sin borrador abierto al actualizar se rellena el título de cada versión con el título vigente. En piezas **con un borrador abierto** no se puede saber cuál era el título publicado: sus versiones quedan con título nulo y el revisor sigue viendo el título de trabajo hasta que se publique una versión nueva. No se inventan datos.
- **Correo ya reclamado (F06):** un envío que el worker ya había reclamado y que está en la llamada al proveedor en ese instante no se puede retirar; la comprobación previa al envío cubre la ventana restante. Las filas terminadas (`sent`/`expired`/`failed`) conservan la dirección sin cuerpo hasta que `housekeeping` las limpia (14 días): sirve también al tope por destinatario. Es una decisión consciente; si se exige borrarlas de inmediato, el tope por destinatario perdería su historial.
- **`MP_MODE=live` en desarrollo (F01)** ahora impide arrancar la app. Es intencional: es la única forma de que ningún camino pueda crear un checkout real fuera de producción.
- **Aviso de purga reiniciado (F08):** el espacio recibe un segundo aviso (nuevo plazo de 7 días) en el caso renovar+devolver; es el comportamiento pedido.
- **Reporte de `jobs purge` (F09):** `candidates` ahora cuenta solo los elegibles; `skipped` incluye los no elegibles por motivo (`no_notice_cycle`, `notice_failed`, `notice_too_recent`, `notice_not_sent`).
- **Tope de consultas (F07):** 30 por hora por espacio, compartido por botón y retorno. Si el usuario vuelve del pago y ya agotó el tope, la pantalla lo dice y el acceso sigue pudiéndose conceder por el webhook o por la conciliación programada.
- **No se hizo:** revisión de Codex, recorrido en navegador real, prueba con lector de pantalla, prueba de carga, ningún proveedor externo.

## 7. Filas A01–B20 afectadas (las 40 siguen en `docs/ENTREGA.md`)

| ID | Cambio de estado |
|---|---|
| A07 | Mejora: la cola de correo ya no conserva el cuerpo de una cuenta eliminada (F06) |
| A09 | El texto del ejemplo ahora es veraz (F12) |
| A16 | Sin cambio de estado; el cobro live en desarrollo queda cerrado (F01) |
| A20 | Mejora: la eliminación cancela también los correos pendientes (F06) y la exportación es consistente (F10); sigue pendiente el plazo contable |
| B04/B05/B12 | B12 pasa a **verificado con concurrencia** (el tope por destinatario es atómico, F05); B04 y B05 sin cambio |
| B07 | Sin cambio (con simulador); el retorno del pago comparte el tope (F07) y la conciliación consulta con tope |
| B16 | Sin cambio |
| B18 | Evento nuevo de agotamiento de correo (`mail_failed_permanent` con `attempts_exhausted`) |
| Resto | Sin cambio |

## 8. Qué impide todavía aceptar clientes reales

Sin cambios respecto a la sección 13 del informe anterior: prueba real con Mercado Pago (aprobado, rechazado→aprobado, devolución, notificación auténtica), correo real recibido con reintentos y planificador de `mail`, Supabase Storage, base de producción declarada con HTTPS/cookies `Secure`/HSTS, tareas programadas y autenticadas, respaldo y restauración del proveedor, y decisiones del propietario (datos del responsable, impuestos, reembolsos, retención, revisión legal). Este trabajo no autoriza publicar ni vender.
