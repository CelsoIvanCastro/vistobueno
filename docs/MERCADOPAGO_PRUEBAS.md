# Mercado Pago: pruebas de la integración existente (estado y pasos)

Fecha: 3 de octubre de 2026. Alcance: configurar y comprobar la integración de Checkout Pro **ya existente**; no se cambió código del producto ni se activó nada productivo. Credenciales de **prueba**; ningún secreto está en este documento, en `.env.example`, en Git ni en chats.

## Qué se hizo y qué resultó (real, contra la API de Mercado Pago)

| Comprobación | Resultado |
|---|---|
| Configuración local privada | `.env.mercadopago.nosync` en la raíz del proyecto (permisos 0600; ignorada por Git por `.env.*` y por iCloud por el sufijo `.nosync`, porque el proyecto vive en una carpeta sincronizada). Contiene `APP_ENV=development`, `MP_MODE=test`, `PAYMENTS_PROVIDER=mercadopago`, `MP_ACCESS_TOKEN`, `MP_COLLECTOR_ID` y `MP_WEBHOOK_SECRET` (**vacía**). `.env.example` solo recibió una nota sin valores. No se usa `.env`/`.env.local` a propósito (los cargarían los tests y el e2e) |
| Token de prueba | `GET /users/me` → **200**, `site_id=MLM`, usuario de prueba, **el ID coincide con `MP_COLLECTOR_ID`** |
| Checkout Pro | La API **crea una preferencia** con las credenciales de prueba (MXN, expiración) y devuelve `sandbox_init_point` (host `sandbox.mercadopago.com.mx`). No se realizó ningún pago ni cobro |
| Comando | `npm run mp:check` repite estas comprobaciones sin imprimir secretos. Desde la ronda 4 (H02) funciona por etapas: configuración de prueba → identidad (`/users/me` 200, `test_user`, vendedor coincidente) → creación de preferencia; **ante cualquier validación fallida se detiene sin crear nada y sale con código ≠ 0**; con 0 solo asegura ese alcance (`validacionIntegral:false` siempre: webhook, pago, concesión y devolución no se comprueban). `npm run dev:mp` arranca la app con esa configuración (carga el archivo explícitamente). La tabla de arriba corresponde a la ejecución real de la ronda 3, anterior a ese endurecimiento; en la ronda 4 no se volvió a ejecutar contra la API |

## Lo que NO está comprobado (y por qué)

- **Webhook, pago aprobado, pago rechazado, concesión del periodo y devolución en prueba:** no se ejecutaron. Faltan (1) una **URL HTTPS de pruebas controlada por el usuario** y (2) la **clave del webhook** que genera el panel al registrarla. Sin `MP_WEBHOOK_SECRET` la app **no habilita el cobro a propósito** (no podría verificar la notificación), así que la pantalla «Cuenta» muestra que el cobro no está disponible.
- No se publicó nada ni se abrió ningún túnel (requiere tu autorización), no se compró dominio y no se cambió a `live`.
- El pago en sí lo hace el **comprador ficticio en la página de Mercado Pago** (iniciar sesión con la cuenta de prueba y pagar con una tarjeta de prueba). Eso no lo ejecuta el asistente: introducir la contraseña de esa cuenta y datos de tarjeta en un sitio de terceros debe hacerlo el usuario.
- Una notificación simulada desde el panel **no** sustituye un pago de prueba procesado por Mercado Pago.

## Pasos concretos para completarlo (en este orden)

1. **Elegir y autorizar la URL HTTPS de pruebas** (tu dominio o un túnel que tú decidas abrir). Poner su origen en `APP_URL` de `.env.mercadopago.nosync` (hoy está comentada).
2. **Registrar el webhook** en Mercado Pago: aplicación VistoBueno → Webhooks → Configurar notificaciones → **Modo de prueba** → URL `https://<origen>/api/webhooks/mercadopago` → evento **Pagos (legacy)** (el código espera `type: payment`; **no** seleccionar «Order»). Guardar y copiar la **clave secreta** generada.
3. Pegar esa clave en `MP_WEBHOOK_SECRET` de `.env.mercadopago.nosync` (no inventar ninguna).
4. Terminales: `npm run db:dev` y `npm run db:migrate`; luego `npm run dev:mp` (la base de desarrollo, con datos ficticios; `npm run db:seed` crea un propietario ficticio). El origen HTTPS debe apuntar a `localhost:3000`.
5. Como propietario: «Cuenta y pagos → Renovar 30 días» (redirige al `sandbox_init_point`). **Pago aprobado:** con el comprador ficticio y una tarjeta de prueba que apruebe → debe llegar el webhook firmado y activarse el plan **una sola vez**. **Pago rechazado:** repetir con una tarjeta de prueba que rechace → la orden debe seguir abierta y no concederse nada; luego un pago aprobado posterior debe concederse (R6).
6. **Devolución:** si el entorno de pruebas lo permite, devolver el pago aprobado desde el panel y comprobar que el webhook posterior retira el periodo. Anotar cualquier escenario que el proveedor no permita.
7. Con todo lo anterior, el asistente puede verificar en la base (órdenes, pagos, eventos, periodos) y en la app, y documentar el resultado.

Hasta completar 1–6, el estado es: **credenciales de prueba verificadas contra la API; integración de extremo a extremo (webhook, pago, devolución) pendiente**.
