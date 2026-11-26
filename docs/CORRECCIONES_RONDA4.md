# Correcciones de la cuarta revisión independiente (H01–H03) — 3 de octubre de 2026

Origen: `REVISION_VISTOBUENO_RONDA4.md` (G01–G04 cerrados; G05 parcial; 2 P2 y 1 P3 abiertos). Continúa a [CORRECCIONES_RONDA3.md](CORRECCIONES_RONDA3.md). El informe independiente y sus evidencias (`…/evidencia_revision4`) se conservaron sin tocar; sus sondas se leyeron y se integraron como regresiones con el resultado **correcto** como expectativa.

## 1. Estado real

- **H01, H02 y H03: corregidos y verificados en local**, cada uno con regresiones que fallan si se desactiva su corrección (11/11 comprobaciones de mutación, sección 4).
- **Correcciones locales verificadas; listo para validación externa. NO listo para ventas** (sección 7). Esta ronda no tocó ningún proveedor externo: no se ejecutó `mp:check` real, no se creó ninguna preferencia y no se envió ningún correo.
- Sin revisión de Codex en esta ronda (el encargo no la pidió).

## 2. Matriz H01–H03

| ID | Sev. | Causa (verificada) | Cambio | Archivos | Comando | Evidencia | Estado |
|---|---|---|---|---|---|---|---|
| H01 | P2 | El worker retenía una conexión en su transacción de envío y, ante un error del proveedor, `sendMail` pedía **otra** conexión del mismo pool (`logSecurity`) para registrar el fallo. Con 10 workers (`kick()` desde peticiones simultáneas) los 10 retenían una y esperaban otra: quedaba bloqueado todo el pool | 1) `sendMailRaw`: transporte **puro**, sin base de datos; devuelve el evento y no lo registra. `sendMail` (sin conexión retenida: avisos de retención y soporte) sigue registrando. 2) El worker registra sus eventos **después** de cerrar la transacción (confirmada o revertida), en `finally`, con espera acotada (`OPS.mailLogWaitMs`=3 s): el estado del mensaje ya está confirmado, así que un registro lento o fallido nunca deja el trabajo abierto. 3) Error de la transacción (p. ej. caída de la base): el mensaje vuelve a la cola con espera (o, si tampoco se puede, lo recupera el lease). 4) Límite de **3 envíos simultáneos por proceso** (`OPS.mailMaxConcurrentSends`): cada envío retiene 1 conexión hasta 10 s; con el pool en 10, un proveedor lento nunca deja menos de 7 libres para login y lecturas; quien espera turno no retiene conexión. Se conservan el bloqueo compartido por usuario y la revalidación de G04 | `src/server/mail.ts`, `src/lib/limits.ts` | `npx vitest run tests/mail-pool.test.ts tests/mail-delete.test.ts tests/mail.test.ts` | `tests/mail-pool.test.ts` (6): PostgreSQL real, pool max 10, 10 workers, proveedor HTTP local | **Corregido y verificado** |
| H02 | P2 | `mp-check.ts` solo **imprimía** `test_user`, la coincidencia del vendedor y la respuesta de `/users/me`; intentaba `Preference.create` igualmente y el rechazo de la creación terminaba con 0 | Reescrito como módulo (`runMpCheck`) con las fronteras externas (red y SDK) inyectables y un CLI delgado. **Etapas**: (1) configuración de prueba, (2) identidad, (3) preferencia; cada una exige la anterior y la escritura (3) solo ocurre si 1 y 2 pasaron. Cualquier validación fallida, red, timeout, respuesta inválida o incompleta, 401, cuenta no ficticia, vendedor distinto o rechazo de la creación → **salida 1** (y excepciones inesperadas también). Identificadores normalizados (espacios, ceros a la izquierda, número/texto) y estructura exigida (`id` numérico, `site_id`, `tags`). Informa `validacionIntegral:false` **siempre** y `noVerificado` (webhook, pago, concesión, devolución). Token redactado en todo mensaje | `scripts/mp-check.ts` | `npx vitest run tests/mp-check.test.ts` | `tests/mp-check.test.ts` (26) sobre el script real; el CLI se prueba como proceso (archivo inexistente y `MP_MODE=live` → 1) | **Corregido y verificado** |
| H03 | P3 | Un único acumulador mezclaba stdout y stderr: el resto sin salto de línea de stdout se anteponía al aviso `close timed out` de stderr y la expresión regular (anclada al inicio) no coincidía → éxito con un cierre atascado | `scripts/close-scan.mjs`: **un escáner por flujo** (búfer y `StringDecoder` propios), fragmentos reconstruidos dentro de cada flujo, resto final consumido en `end()`, ANSI/CRLF tolerados; `close timed out after Nms` se reconoce como final de línea (también con progreso pegado delante) y `error during close` al inicio. El wrapper espera el cierre del proceso y de ambas salidas, y conserva proceso/señal/código/reporte/inicio | `scripts/close-scan.mjs`, `scripts/run-vitest.mjs` | `npx vitest run tests/run-vitest.test.ts` | `tests/run-vitest.test.ts` (29): Vitest real aislado + parser | **Corregido y verificado** |

## 3. Evidencia

### H01 — recuperación del pool ante 503 (`tests/mail-pool.test.ts`)
Configuración: PostgreSQL 17 real temporal, **pool por defecto (max 10)**, diez `processMailQueue({limit:1})` concurrentes, proveedor HTTP local (`127.0.0.1`, sin red externa) que responde cuando llegaron las 10 peticiones (obliga a retener 10 conexiones a la vez) y límite de envíos subido a 10 solo en estas pruebas para presionar el pool al máximo.

| Caso | Resultado observado |
|---|---|
| Control 200 | 10/10 enviados, `maxInflight`=10, `waiting`=0, **idle = total**, lectura ajena responde |
| **503** (el escenario del defecto) | los 10 terminan (límite de la prueba 10 s), 10 reintentos programados (`pending`, intento 1, `last_error=http_503`, `next_attempt_at` futuro, cuerpo conservado), **`waiting`=0 e idle = total**, lectura ajena < 1 s, **10 eventos `mail_failed` con `http:503` y sin tokens ni destinatarios** |
| Proveedor **lento** con el límite por defecto (3) | solo 3 envíos en curso (`received`=3), ≤ 3 conexiones ocupadas, la lectura ajena responde < 1 s; al liberar, los 10 se envían y `maxInflight` ≤ 3 |
| **Timeout** del transporte (proveedor colgado; `AbortSignal.timeout` acortado a 300 ms) | los 10 terminan, `reason=timeout`, reprogramados, pool libre |
| El **registro del error falla** (restricción que rechaza todo INSERT de eventos) | los 4 workers cierran su trabajo (estado confirmado antes de registrar), sin conexiones retenidas |
| El **registro queda bloqueado** (`LOCK TABLE … ACCESS EXCLUSIVE`) | el worker no espera indefinidamente: cierra en < 6 s (acotado por `mailLogWaitMs`) con el estado ya confirmado |

Sin la corrección (mutación «registro anidado dentro de la transacción» = comportamiento original) **5 de las 6 pruebas fallan** y el escenario 503 agota el tiempo. Regresión G04 (encolado/eliminación, 10 pruebas en `mail-delete.test.ts`) y los 10 controles de `mail.test.ts` siguen en verde: los bloqueos por usuario no se retiraron.

### H02 — ausencia de escrituras tras una validación fallida (`tests/mp-check.test.ts`)
Para cada una de estas condiciones: **cero llamadas de creación**, etapa `preferencia` ausente del informe, **salida ≠ 0**, token ausente del informe: cuenta sin `test_user`, sin `tags`, vendedor distinto, HTTP 401 (también con cuerpo que parece válido), HTTP 500, respuesta que no es JSON o `null`, `id` no numérico o ausente, `site_id` ausente, `tags` con tipos inválidos, fallo de red y timeout. **Modo live** (y `""`, `undefined`, `prod`, `LIVE`) y configuración incompleta (token o colector ausente o mal formado): **cero llamadas de red y de creación**. Creación rechazada (excepción): **salida ≠ 0**, identidad correcta y preferencia fallida (etapas distintas), `[token]` redactado. Preferencia sin `id` o sin `sandbox_init_point`: fallo. Control válido con creación simulada: **0** con `alcance: "identidad de prueba + preferencia"`, `validacionIntegral:false`, `integracionCompleta:false` y `noVerificado` (4 elementos). Cierra con proceso real: archivo de configuración inexistente → 1; `MP_MODE=live` → 1, sin imprimir el token.

**Qué verifica `npm run mp:check` y qué significa su código:** 0 = pasaron configuración de prueba, identidad (`/users/me` 200, `test_user`, vendedor coincidente) y creación de una preferencia (alcance limitado); ≠ 0 = alguna etapa falló o hubo un error. **Nunca** declara una validación integral: webhook, pago aprobado/rechazado, concesión y devolución quedan `noVerificado`; la falta de HTTPS o de clave de webhook se lista en `pendiente` sin cambiar el código.

### H03 — cierre atascado con streams mezclados (`tests/run-vitest.test.ts`)
Con **Vitest real** (proyecto aislado `tests/wrapper-fixtures`, sin retirar el intervalo abierto): teardown que escribe progreso **sin salto de línea en stdout** y deja el proceso vivo → Vitest avisa `close timed out after 1500ms` por stderr con el reporte verde (`Tests 1 passed`) → el wrapper sale **≠ 0** y explica «el cierre se atascó». Segundo control real: progreso sin salto en stdout + `error during close` por stderr con el código de salida enmascarado → **≠ 0** (exige búferes independientes: con un acumulador compartido esta prueba falla). Se conservan: verde normal → 0; aserción roja, error de teardown (también tras limpiar PostgreSQL), cierre atascado normal, terminación forzada (SIGKILL), binario inexistente, reporte ausente/inválido/con fallos/sin pruebas, código ≠ 0, señal → todos ≠ 0, y las advertencias o menciones en medio de una frase → 0. Parser (6 pruebas): aviso dividido entre fragmentos, resto final sin salto, multibyte partido (líneas reconstruidas sin U+FFFD), ANSI/CRLF, progreso pegado en el mismo flujo y búferes independientes en ambos órdenes de llegada.

## 4. Comprobaciones de mutación (11/11)
H01: registro dentro de la transacción (original), sin límite de envíos simultáneos, registro sin espera acotada. H02: sin exigir `test_user`/vendedor antes de crear, estado HTTP no exigido, `live` permitido, creación rechazada con salida 0, error de red que no detiene. H03: un solo búfer para stdout y stderr, resto final sin consumir, sin decodificador incremental. Todas hacen fallar su prueba. Dos mutaciones no se detectaron al principio (búfer compartido y decodificador) y exigieron pruebas más precisas: un control real con `error during close` tras progreso sin salto, y observar las líneas reconstruidas.

## 5. Comandos y resultados (versión final, una ejecución integrada)

| Comando | Resultado |
|---|---|
| `npm run lint` · `npm run typecheck` | código 0 |
| `npm test` | **25 archivos, 255/255**, código 0 |
| `npm run test:e2e` | **4 archivos, 48/48**, código 0 (incluye el build, sin advertencias) |
| **Total** | **303** (255 + 48) |

Desglose de `npm test`: billing 18, config 5, contrast 20, db 4, environment 6, isolation 1, legacy-titles 3, lifecycle 7, limits 9, lock-order 1, mail 10, mail-delete 10, **mail-pool 6**, migrations 5, **mp-check 26**, reconcile 17, retention 10, review 18, review-race 7, review-submissions 8, **run-vitest 29**, static 5, storage-generation 5, storage-queue 12, uploads 13. e2e: a11y 3, auth 13, flow 18, r-fixes 14.

Un fallo intermedio propio, ya corregido: mis pruebas de H01 dejaban una fila de correo pendiente que `mail.test.ts` (con reloj adelantado) encontraba vencida; ahora cada prueba de H01 limpia la cola. No se repitieron la auditoría de dependencias, el respaldo ni el recorrido visual (estos cambios no tocan esas áreas).

## 6. Límites y asuntos ajenos (sin ampliar el encargo)
- El envío sigue reteniendo una conexión de base de datos mientras dura la llamada al proveedor (compromiso de G04 para cerrar la ventana con la eliminación de la cuenta); ahora acotado a 3 por proceso y 10 s por envío. Si se despliega con varias instancias, el límite es por proceso.
- `connectionTimeoutMillis` del pool sigue sin definirse (una adquisición puede esperar indefinidamente ante un agotamiento por otra causa). No es parte de H01; queda anotado.
- `mp-check` valida `test_user` con la etiqueta que devuelve `/users/me` (la misma que ya usaba el diagnóstico y que el informe de la ronda 4 confirmó); no se adivinaron otros indicadores del proveedor.

## 7. Estado: «listo para validación externa», no «listo para ventas»
Pendiente externo concreto (nada se dio por comprobado por haber pasado simuladores): URL HTTPS de pruebas controlada por el usuario y webhook registrado en Mercado Pago (clave en `MP_WEBHOOK_SECRET`); pago de prueba aprobado y rechazado de extremo a extremo con el comprador ficticio y devolución si el entorno lo permite ([MERCADOPAGO_PRUEBAS.md](MERCADOPAGO_PRUEBAS.md)); correo recibido de un proveedor real con reintentos y planificador de `mail`; bucket privado y base del proveedor (incluida restauración); tareas programadas y autenticadas; HTTPS/HSTS/cookies `Secure`; y la configuración comercial (responsable, impuestos, reembolsos, retención, revisión legal). Este trabajo no autoriza publicar ni vender.
