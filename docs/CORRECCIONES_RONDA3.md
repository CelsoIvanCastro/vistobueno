# Correcciones de la tercera revisión independiente (G01–G05) — 3 de octubre de 2026

Origen: `REVISION_VISTOBUENO_RONDA3.md` (9 de 12 hallazgos anteriores corregidos, 3 parciales; 4 P2 y 1 P3 abiertos). Continúa a [CORRECCIONES_REVISION_ACTUALIZADA_2026-10-02.md](CORRECCIONES_REVISION_ACTUALIZADA_2026-10-02.md). Las revisiones originales y sus evidencias se conservan sin tocar (`/Users/tytruby32/Documents/Codex/…/evidencia_revision3`; sus sondas se leyeron y se convirtieron en regresiones con el resultado **correcto** como expectativa).

## 1. Estado real

- **5 de 5 hallazgos corregidos y verificados en local** (G01–G05), cada uno con una regresión que falla si se desactiva su corrección (16/16 comprobaciones de mutación, sección 4).
- **0 verificados contra proveedores externos.** Esto no es «listo para vender» (sección 9).
- La revisión final de Codex (sección 8) encontró **4 problemas más, todos reales y ya corregidos** (relleno de 0011 que reconstruía títulos con datos actuales → migración 0015; un worker podía cancelar una verificación legítima antes del commit del registro; ventana entre comprobar y enviar en el worker; cierre atascado no detectado por el envoltorio). G03 salió sin hallazgos.
- Hallazgos propios durante el trabajo, ya corregidos: (a) mi primer diseño de G04 (bloqueo sobre la fila del usuario) **rompía el registro**: Better Auth invoca el envío de la verificación cuando la fila del usuario recién creado todavía no es visible desde otra conexión; lo detectó el e2e y se rediseñó (sección 3, G04); (b) quitar el hook `beforeExit` de `embedded-postgres` para G05 rompía su limpieza (`done is not a function`); se cambió por un parche que solo conserva el `exitCode`.
- Recorrido en navegador real hecho (sección 7). Revisión de Codex: sección 8.

## 2. Matriz G01–G05

| ID | Sev. | Causa (verificada) | Solución | Archivos | Pruebas | Estado |
|---|---|---|---|---|---|---|
| G01 | P2 | 0011 dejó `title=NULL` en las versiones de piezas con borrador abierto; el revisor sustituía NULL por el título mutable de `pieces`, y publicar el borrador heredado no capturaba su título | **Nunca** se sustituye un título desconocido (y la migración **0015** revierte lo que 0011 había reconstruido con el título actual en las versiones ANTERIORES a la vigente de piezas sin borrador): una versión publicada sin título muestra «Título histórico no disponible» (`src/lib/titles.ts`). `publishDraft` captura el título del borrador heredado (el de trabajo vigente, que el propietario ve y edita) en la misma transacción, con el borrador y la pieza bloqueados, antes de volverlo inmutable. Migración **0012**: restricción `CHECK (state <> 'published' OR title IS NOT NULL) NOT VALID` — se exige a las filas nuevas y no obliga a conservar títulos históricos desconocidos. Las versiones ya publicadas (con o sin título) **no se tocan** | `db/migrations/0012_published_title_guard.sql`, `db/migrations/0015_historic_titles_honest.sql`, `src/lib/titles.ts`, `server/pieces.ts`, `server/review.ts` | `tests/legacy-titles.test.ts`: transición real 0010→0012, publicar v2 intacta → aprobar → v3 privada; instalación limpia; la base rechaza publicar/insertar sin título | **Corregido y verificado** |
| G02 | P2 | La consulta de versiones del revisor omitía `title` y el encabezado usaba `piece.title` aun con `?v=1` | Cada versión trae su título; encabezado, alt de la imagen, cuerpo, comentarios y decisión son de la **misma** versión elegida. El propietario ve «Título de esta versión» y el alt de cada una. Se mantiene el aviso de versión antigua y la ausencia de formularios en versiones obsoletas | `server/review.ts`, `server/pieces.ts`, `app/review/piezas/[id]/page.tsx`, `app/app/piezas/[id]/page.tsx` | `tests/legacy-titles.test.ts`, e2e `r-fixes` (HTML real con imagen y alt vacío), navegador real | **Corregido y verificado** |
| G03 | P2 | El upsert compensatorio usaba `ON CONFLICT DO NOTHING` y el worker borraba la tarea incondicionalmente al llegar la respuesta de su DELETE (anterior a la escritura tardía) | Cola con **generación monótona** y `claim_token` (migración **0013**). Registrar una compensación (`registerDeletionNeed`) hace un upsert atómico que **avanza la generación** y libera lease y token aunque la tarea esté en vuelo. El worker solo cierra (`DELETE … WHERE generation=$ AND claim_token=$`) o reprograma el trabajo que reclamó; si cambió, su resultado se descarta (`superseded`) y el trabajo nuevo queda intacto y elegible. Sin transacciones abiertas durante el I/O. Los bytes se liberan solo al cerrar la generación vigente | `db/migrations/0013_deletion_generation.sql`, `server/files.ts` | `tests/storage-generation.test.ts` (5): intercalado exacto, variante con PUT correcto, worker muerto/reinicio, error persistente + generación nueva, dos workers; `tests/storage-queue.test.ts` | **Corregido y verificado** |
| G04 | P2 | El borrado no se coordinaba con un encolado en curso y la cola no revalidaba al usuario | Los correos de autenticación llevan la **identidad estable** (`user_id`, migración **0014**). Bloqueo común de asesoría **por usuario**: compartido al encolar, exclusivo en `deleteAccount`; la revalidación ocurre dentro del bloqueo (marca `deleted_user_ids`; la recuperación exige además que la fila exista). Borrado primero → no se crea el mensaje; encolado primero → el borrado espera y luego cancela el pendiente y borra su cuerpo. El worker comprueba, envía y registra el resultado **bajo el mismo bloqueo compartido del usuario** (la eliminación espera a que termine la llamada al proveedor; si el borrado confirmó antes, no se envía), revalida por **id** (no por dirección) y distingue «usuario eliminado» (marca → cancela) de «usuario aún no visible» (período de gracia de 2 min → vuelve a la cola sin gastar el intento), así que nada se asocia a otra cuenta con el mismo correo | `db/migrations/0014_mail_user_identity.sql`, `server/mail.ts`, `server/account.ts`, `server/auth.ts`, `server/jobs.ts` | `tests/mail-delete.test.ts` (10) + migración + e2e `r-fixes` con handlers y acción reales | **Corregido y verificado** (límite: sección 6) |
| G05 | P3 | El wrapper usaba el JSON anterior al cierre y `r.status !== 1` | Causa raíz: Vitest 5.0.3 **sí** marca `process.exitCode=1` al fallar el cierre (`_checkUnhandledErrors`) pero el hook de `embedded-postgres` (`async-exit-hook`, `beforeExit` con código 0) lo pisaba. Capa 1: `tests/pg.ts` conserva el `exitCode` (sin quitar sus hooks de limpieza). Capa 2: el envoltorio exige proceso iniciado, **sin señal, código exactamente 0** (esperando `close`, proceso y salidas ya cerrados), reporte válido con ≥1 prueba y ninguna línea `error during close` ni `close timed out after …ms` (cierre atascado y forzado) | `scripts/run-vitest.mjs`, `tests/pg.ts` | `tests/run-vitest.test.ts` (21) con un proyecto aislado `tests/wrapper-fixtures` | **Corregido y verificado** |

## 3. Evidencia de los intercalados

### G03 — DELETE antiguo vs escritura tardía (PostgreSQL y filesystem reales, barreras deterministas, sin `sleep`)
`tests/storage-generation.test.ts`, caso exacto de la revisión:
1. La reserva caduca con su PUT pendiente → tarea de generación 1 (con los bytes).
2. El worker la reclama y hace el DELETE (el archivo aún no existe); su **respuesta** queda retenida en una barrera.
3. El PUT escribe el archivo en disco y pierde su respuesta (timeout).
4. La compensación encuentra la tarea **en vuelo**: avanza a la generación 2 y libera lease y token.
5. Llega la respuesta del DELETE antiguo → `superseded: 1`, `done: 0`: **no cierra nada**.
6. Resultado: el archivo físico sigue ahí, **1 tarea (generación 2)** y los bytes siguen contados (antes: archivo=1, tareas=0, bytes=0). Una ejecución posterior, pasada la espera, borra el archivo **del almacenamiento** y cierra el trabajo (archivo=0, tareas=0, bytes=0).

Otros casos del mismo archivo: variante con PUT que responde bien y borrado compensatorio fallido; worker muerto cuyo lease sigue vigente (la generación nueva se procesa tras el «reinicio» y la respuesta tardía del zombi no libera bytes dos veces); un error tardío del worker anterior no pisa el trabajo nuevo y, con error persistente, se agotan los reintentos hasta `failed` y una compensación posterior lo reactiva; dos workers concurrentes no procesan la misma generación. El caso ya corregido (la primera tarea había terminado) sigue cubierto en `storage-queue.test.ts`.

### G04 — recuperación vs eliminación de cuenta
- **Orden A (el borrado gana):** una conexión retiene el bloqueo exclusivo del usuario; el encolado espera; se confirma el borrado → `{ queued:false, reason:"user_gone" }`, 0 filas, 0 envíos. Repetido para recuperación y verificación.
- **Orden B (el encolado gana):** el encolado se pausa dentro de su transacción con el **mismo** advisory lock de la aplicación; la eliminación real (`deleteAccount`) espera el bloqueo exclusivo; al soltar, el encolado confirma y la eliminación **cancela** el mensaje (`expired`, cuerpo nulo, `account_deleted`); 0 correos entregados.
- **Reintento tras eliminar** (misma identidad) y **mismo correo con otra identidad**: el id viejo no puede encolar aunque exista una cuenta nueva con esa dirección; la cuenta nueva solo recibe lo suyo; un mensaje pendiente del usuario eliminado lo cancela el worker por id.
- **HTTP real** (`tests/e2e/r-fixes.test.ts`): `/api/auth/request-password-reset` pausada dentro del encolado + acción `account.delete` con contraseña → 200/200, usuarios 0, mensaje cancelado y sin cuerpo, **ningún correo de recuperación en la bandeja ni tras correr el worker**; recuperar otra vez devuelve 200 sin mensaje; una cuenta nueva con el mismo correo recibe solo su verificación.
- **Migración 0014** (`migrations.test.ts`): mensajes vivos ligados al usuario que hoy tiene la dirección; sin usuario → cancelados y sin cuerpo; lo histórico intacto.

### G05 — controles negativos del envoltorio
`tests/run-vitest.test.ts` ejecuta el envoltorio sobre un proyecto de Vitest aislado (los casos rojos son controles deliberados y **no** cuentan como defectos del producto ni hacen fallar la suite): prueba verde con cierre correcto (PostgreSQL real) → 0; aserción roja → ≠0; **prueba verde + `globalTeardown` que limpia PostgreSQL y después lanza error → ≠0**; el mismo con el código de salida deliberadamente enmascarado (`process.exit(0)` en `beforeExit`) → ≠0 por la línea `error during close`; terminación anómala (SIGKILL al proceso principal) → ≠0; con un Vitest falso: reporte ausente/inválido/con fallos/sin pruebas, código 3, `error during close` por stderr y por stdout, señal SIGTERM y binario inexistente → ≠0; una advertencia o una frase que solo **menciona** `error during close` → 0 (sin falsos positivos). Además, **sin** el envoltorio, Vitest ya sale con 1 en los dos casos rojos reales y sin el `TypeError` del hook.

## 4. Comprobaciones de mutación

Desactivada cada corrección, su prueba **falla**: G01 (fallback al título de la pieza; sin captura al publicar; migración 0015 sin efecto), G02 (consulta sin título), G03 (cierre incondicional; sin avanzar la generación), G04 (sin marca de usuario eliminado —detectada solo tras añadir el caso de la verificación—; borrado sin bloqueo común; worker sin revalidar; worker sin período de gracia; worker sin el bloqueo del usuario), G05 (envoltorio ignora errores de cierre; no detecta el cierre atascado; `tests/pg.ts` sin conservar el `exitCode`; envoltorio que acepta cualquier código distinto de 1). 16/16.

## 5. Comandos y resultados (versión final)

| Comando | Resultado |
|---|---|
| `npm run lint` · `npm run typecheck` | código 0 |
| `npm test` | **23 archivos, 215/215**, código 0, dos ejecuciones seguidas (PostgreSQL 17 real temporal; envoltorio de G05) |
| `npm run test:e2e` | **4 archivos, 48/48**, código 0 (incluye el build, sin advertencias) |
| `npm audit --omit=dev` | 0 vulnerabilidades (sin cambio de dependencias) |

Desglose de `npm test`: billing 18, config 5, contrast 20, db 4, environment 6, isolation 1, legacy-titles 3, lifecycle 7, limits 9, lock-order 1, mail 10, mail-delete 10, migrations 5, reconcile 17, retention 10, review 18, review-race 7, review-submissions 8, run-vitest 21, static 5, storage-generation 5, storage-queue 12, uploads 13. e2e: a11y 3, auth 13, flow 18, r-fixes 14.

**Instalación limpia y actualización:** `tests/migrations.test.ts` aplica 0001–0015 en base limpia (idempotente) y la actualización desde 0003 con datos heredados; `0013→0014` tiene su prueba con mensajes heredados; `legacy-titles.test.ts` recorre 0010→0015 (también como instalación que ya aplicó 0011–0014 y luego recibe 0015). Además, las migraciones 0011–0014 (0015 se añadió después) se aplicaron **sobre la base de desarrollo real que ya tenía datos de sesiones anteriores**, sin errores.

**Real vs doble:** esquema, triggers, bloqueos, carreras, colas, migraciones y filesystem sobre PostgreSQL y disco reales; dobles locales para correo (transporte inyectado y proveedor HTTP falso) y pagos (simulador). Proveedores externos: ninguno en los 5 hallazgos.

## 6. Limitaciones conocidas de estas correcciones

- **Títulos históricos irrecuperables (G01):** no se reconstruyen. Se muestran como «Título histórico no disponible»; en bases que ya aplicaron 0011 y publicaron un borrador heredado antes de este arreglo, esa versión también queda sin título (no se puede saber cuál fue). La versión publicada **vigente** de una pieza heredada sin borrador conserva el título que 0011 le dio (el que la describía entonces); 0015 solo revierte las anteriores.
- **Un mensaje ya entregado al proveedor (G04)** no se puede retirar. Ya no hay ventana entre comprobar y enviar (todo ocurre bajo el bloqueo del usuario), a costa de que el worker mantenga una conexión de base de datos durante la llamada al proveedor y de que la eliminación espere, como máximo, el tiempo de esa llamada. Las filas terminadas conservan la dirección sin cuerpo hasta 14 días (también sirven al tope por destinatario); `deleted_user_ids` guarda solo el id opaco 7 días.
- **La verificación del registro** se encola antes de que la fila del usuario sea visible: por eso su existencia no se exige al encolar (solo la marca de eliminado) y sí al enviar.
- **G05:** el parche de `process.exit` vive solo en el arnés de pruebas (`tests/pg.ts`), nunca en el producto.
- No se hizo lector de pantalla, Safari/Firefox ni prueba de carga.

## 7. Recorrido en navegador real (G01/G02)

Detalle en `docs/evidencia-ronda3/RECORRIDO_TITULOS_NAVEGADOR.md`: sesiones separadas de propietario (`localhost`) y revisor (`127.0.0.1`), revisor a 375 px solo con teclado (foco visible, sin desbordamiento 375/375). v1 «Oferta original v1» aprobada con comentario; v2 «Oferta nueva v2 SIN APROBAR» publicada: la vista vigente muestra v2 «En revisión»; **«Versión 1» muestra el título, el alt, el cuerpo, el comentario y la decisión de v1 con «Aprobado»**, con el aviso de versión antigua y sin formularios; en la base v2 sigue sin decisión. La pieza heredada sin título muestra «Título histórico no disponible» y no aparece el título de trabajo privado en ninguna parte del HTML. Límite: las capturas se inspeccionaron durante la sesión pero el navegador integrado no las guarda como archivos; lo observado está registrado por DOM.

## 8. Revisión de Codex

**Una sola revisión concentrada, estática y de solo lectura** del diff G01–G05 y sus regresiones (≈4 min, tarea en segundo plano, sin delegaciones; no ejecutó pruebas ni tocó archivos). No es una certificación.

- **G03: sin hallazgos** (verificó generación/token en cierre y reprogramación, conservación y liberación única de bytes). Tampoco halló fallback al título mutable en lista/detalle/alt/exportación, ni problemas de bloqueos ni de compatibilidad de `NOT VALID` con `saveDraft`/`discardDraft`; no vio ciclos de bloqueo en encolado/borrado ni otro riesgo del parche de `process.exit`.
- **4 hallazgos de severidad media; los 4 reales (verificados leyendo el código) y corregidos con regresión que falla sin la corrección:**

| # | Hallazgo | Corrección | Prueba |
|---|---|---|---|
| 1 | G01/G02: el relleno de 0011 copiaba el título actual a TODAS las versiones de piezas sin borrador; «Versión 1» mostraba el título de v2 junto a la aprobación de v1 | Migración **0015**: las versiones publicadas antes de 0011 y anteriores a otra también publicada antes vuelven a «desconocido»; la vigente conserva el suyo | `legacy-titles.test.ts` (incluye el caso «instalación que ya aplicó 0011–0014») |
| 2 | G04: un worker podía reclamar la verificación entre el commit del encolado y el del alta y cancelarla definitivamente (usuario «invisible» = «eliminado») | Cancelar solo con marca de eliminado o pasado el período de gracia (2 min); dentro de la gracia vuelve a la cola sin gastar el intento | `mail-delete.test.ts` (2 pruebas) |
| 3 | G04: entre comprobar elegibilidad y enviar, `deleteAccount` podía confirmar y el worker enviaba igual | El worker comprueba, envía y registra bajo el bloqueo compartido del usuario | `mail-delete.test.ts` (2 pruebas: eliminación en curso y envío ya iniciado) |
| 4 | G05: con reporte verde y cierre atascado, Vitest imprime `close timed out after …ms`, fuerza la salida y puede dar 0 | El envoltorio detecta esa línea (inicio de línea, específica) | `run-vitest.test.ts` (Vitest real con un manejador abierto + Vitest falso) |

**Sin segunda ronda:** el encargo permite una sola revisión; estas 4 correcciones están cubiertas **solo por mis pruebas**, no por una verificación de Codex.

## 9. Pendientes externos (nada de esto se dio por comprobado)

Sin cambios respecto a la sección 13 de [CORRECCIONES_REVISION_2026-10-02.md](CORRECCIONES_REVISION_2026-10-02.md): pago de prueba **procesado** por Mercado Pago con notificación auténtica (ver [MERCADOPAGO_PRUEBAS.md](MERCADOPAGO_PRUEBAS.md): credenciales de prueba ya verificadas contra la API; faltan la URL HTTPS, la clave del webhook y el pago con el comprador ficticio), entrega de correo real con reintentos y planificador de `mail`, bucket privado de Supabase, HTTPS/HSTS/cookies `Secure`, tareas programadas y autenticadas, restauración remota de base y objetos, y las decisiones del propietario (responsable, impuestos, reembolsos, retención, revisión legal). Este trabajo no autoriza publicar ni iniciar ventas.
