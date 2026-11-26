# Ronda 6 — rediseño premium y estado de la puesta en marcha (3-oct-2026)

> **Nota (ronda 8):** informe histórico. Las secciones de despliegue y los conteos de pruebas de este archivo quedaron superados por `LANZAMIENTO_VISTOBUENO.md` (ya existen CLI autenticadas de Vercel y Supabase, proyecto Supabase de pruebas y clave de Resend).

## 0. Estado real
**Rediseño implementado y comprobado en local. NO hay URL de pruebas ni comercial: nada está desplegado.** En este equipo no hay CLI ni sesión de ningún alojamiento (Vercel, Netlify, Fly, Railway, Cloudflare), ni de Supabase, ni conectores de despliegue en la sesión, así que ningún paso externo pudo ejecutarse; sí se repitió la comprobación limitada con Mercado Pago (sección 5). Lo que falta de tu lado está en la sección 7, reducido a lo indispensable.

## 1. Dirección implementada y herramientas realmente usadas
**Editorial tecnológica, precisa y expresiva:** hero y cierre en tinta (#111316) con el producto como protagonista, secciones claras en blanco cálido (#F6F4EF), un único acento lima (#D9FF66, siempre con texto oscuro encima), verdes/ámbar/rojos solo semánticos con texto o icono, Bricolage Grotesque + Hanken Grotesk (autoalojadas, OFL; sin fuentes nuevas), retícula de líneas de 1 px, y una marca propia: la palomita que se dibuja una vez en el titular y reaparece enorme en el cierre. Tokens, reglas de uso y movimiento: `DESIGN.md`.

| Herramienta | Uso real |
|---|---|
| `/impeccable` (skill, invocada con la tarea de este encargo) | Playbook de obra nueva/rediseño, `craft-floor` y `animate` leídos antes de editar; contrato de dirección actualizado en `.impeccable/surfaces/src-app-page-tsx.md` y `PRODUCT.md`; detector `impeccable detect` sobre landing, escena, componentes y revisión: **sin hallazgos**. No se invocó una pasada separada de `/impeccable polish`: la coherencia se corrigió en el lote posterior a la inspección. |
| `/emil-design-eng` (skill, invocada) | Solo para las interacciones de la escena del hero y los controles: curvas ease-out propias, `scale(.97)` al pulsar, hover solo con puntero fino, transiciones interrumpibles, desenfoque leve en el cruce de capas, movimiento reducido. |
| `playwright-cli` | Todas las capturas y comprobaciones en navegador real, dos sesiones separadas (propietario y revisor), teclado, `set-reduced-motion`, bloqueo de JavaScript y medición del peso. |
| No usadas | Figma (su conector pide autorización y no hacía falta), AntiSlop, Design Taste, generación de imágenes, equipos de agentes, Codex. |

## 2. Qué cambió
- **Corrección de información:** la landing ya no dice «Mercado Pago en modo de prueba». En entorno de pruebas muestra «Demostración: no se realizan cobros.»; el detalle técnico queda en la cuenta (simulador local vs. configuración de prueba de Mercado Pago) y en la documentación. El texto del banner de pruebas también dejó de hablar de «pagos de prueba». README y documentos: un solo lugar para los conteos (sección 4).
- **Landing** (`src/app/page.tsx`, `components/landing-parts.tsx`): hero «Del primer diseño al visto bueno» con CTA según el estado real (abierto: «Probar gratis» + «Ver cómo funciona»; prelanzamiento: «Recorrer el ejemplo» + «Ver cómo funciona»); beneficios con evidencia visual y jerarquía distinta (comentarios junto al diseño, historial por versión, decisión identificable); tres pasos con escenas; banda lima hacia el ejemplo; precio en panel de tinta (MXN 249 finales, 30 días, pago único, sin renovación automática); FAQ; cierre oscuro con la palomita; pie.
- **Escena del hero** (`components/review-scene.tsx`, historia en `lib/demo-story.ts`, cartel en `components/poster.tsx`): una sola historia ficticia v1 → «Ajusta el titular» → v2 → aprobación de la v2. Pausa, reanudar, ver de nuevo y cuatro pasos accesibles; se reproduce una vez al entrar en pantalla y se detiene fuera de vista o con la pestaña oculta. La misma historia sirve a `/ejemplo`.
- **Movimiento** (`globals.css`, `components/reveal.tsx`): respuesta ~140 ms, paneles ~300 ms, cambios de escena ~560 ms; todo visible por defecto y solo se «arma» lo que está bajo el pliegue.
- **Aplicación:** cabeceras de tinta con el sello, botones lima, foco con anillo, estados vacíos con siguiente acción (panel, piezas, historial), revisión del cliente en dos columnas en escritorio (pieza a la izquierda; decisiones, comentarios y formularios a la derecha) con enlace «Comentar o decidir» en móvil, aviso de versión anterior intacto. Sin cambios en contratos de servidor, autorización, archivos privados, idempotencia, precio ni cuotas.
- Archivos principales: `globals.css`, `components/{ui,app-shell,review-shell,price,faq,icons,landing-parts,review-scene,poster,reveal}.tsx`, `lib/demo-story.ts`, `app/{page,ejemplo/page,entrar/page,layout}.tsx`, `app/app/*`, `app/review/piezas/[id]/page.tsx`, `DESIGN.md`, `PRODUCT.md`.

## 3. Comprobación visual y de comportamiento
Capturas inspeccionadas (antes → después) en `docs/redisenio-ronda6/antes/` y `docs/redisenio-ronda6/despues/` (hero, página completa, precio, panel, pieza, cuenta, revisión; escritorio 1440 y móvil 390). «Antes» = diseño marfil/cobalto de la ronda anterior, capturado con la barra de desarrollo de Next.

| Comprobación | Resultado |
|---|---|
| 1440 y 390 px: hero, precio, panel, pieza, cuenta, revisión | Inspeccionados. La primera ronda mostró y se corrigió en un lote: sello «Aprobada» que tapaba texto del cartel, espacios en las píldoras de versión, pasos de la escena desalineados, nota de precio ilegible sobre tinta, precio partido en dos líneas en móvil, palomita del cierre cruzando los botones en móvil y navegación que se partía a 320 px |
| 320 px (focalizado) | Sin desbordamiento horizontal (`scrollWidth = clientWidth`) en landing, panel, proyecto, pieza y cuenta |
| Recorrido autenticado, dos sesiones separadas | Registro → correo en la bandeja local → pieza con imagen → v1 publicada → enlace → revisora «Marta» comenta/pide cambios («Ajusta el titular») → nueva versión v2 → publicada → revisora aprueba la v2 → historial del propietario (publicó v1, comentó, pidió cambios, publicó v2, aprobó v2) |
| Teclado | Tab recorre cabecera, CTA y pasos de la escena; foco lima visible (3 px) sobre tinta; Enter en un paso lo selecciona, pausa y activa el aviso `aria-live` |
| Movimiento reducido (`set-reduced-motion`) | La escena abre en el estado final, sin botón de pausa, cero bloques ocultos |
| Sin JavaScript (se bloquearon los `.js`) | Titular, CTA, precio y secciones visibles; los pasos de la escena son texto (no botones inertes). El `<noscript>` que fuerza el estado final está en el HTML pero no se probó con JavaScript desactivado del todo |
| Peso y estabilidad (compilación de producción, localhost, sin limitación de red) | HTML 17 KB comprimido, JS 139 KB en 7 archivos, CSS 9 KB, 2 fuentes 74 KB, CLS 0.0011. Es una medición local puntual; no se prometen puntuaciones ni rendimiento en redes reales |
| Limitaciones | Solo navegador Chromium integrado; sin lector de pantalla ni Safari/Firefox; no se grabó el vídeo de la animación (se verificaron las cuatro fases por captura) |

## 4. Comandos y resultados de la última ejecución (3-oct-2026)
| Comando | Resultado | Alcance |
|---|---|---|
| `npm run lint` · `npm run typecheck` | sin errores | local |
| `npm test` | **291/291** (28 archivos); incluye contraste de 38 pares leídos de los tokens, historia de la demostración (la aprobación solo de la v2 con su título), estado de lanzamiento y comprobación estática de que la escena no llama al servidor | local (PostgreSQL real temporal) |
| `npm run test:e2e` | **48/48** (4 archivos; compila antes, sin advertencias) | local (HTTP real, proveedor de correo falso) |
| `npm run mp:check` | identidad de usuario de prueba (HTTP 200, `test_user`, vendedor coincidente) y preferencia creada en el sandbox; **no cobra** | **proveedor externo, alcance limitado**: no prueba webhook, pago ni devolución |
Los conteos viven aquí; el resto de la documentación remite a este archivo.

## 5. Estado de la puesta en marcha externa
| Paso | Estado |
|---|---|
| Entorno HTTPS de pruebas, base y almacenamiento externos, planificador de jobs | **Bloqueado**: sin acceso a ningún alojamiento ni a Supabase en este equipo |
| Mercado Pago: identidad y preferencia sandbox | **Verificado con proveedor (limitado)** |
| Mercado Pago: checkout aprobado/rechazado, webhook firmado, concesión única, conciliación, devolución | **Pendiente**: necesita URL HTTPS pública y que una persona complete el pago de prueba en la página de Mercado Pago (no se introducen datos de tarjeta ni credenciales de comprador en sitios externos) |
| Correo recibido, archivos privados en proveedor, respaldo y restauración en proveedor | **Pendiente** |
| Producción y apertura comercial | **No preparada**: faltan datos reales del responsable y decisiones (sección 7). La web publicable hoy sería la de **prelanzamiento** (registro y compra cerrados también en la API, «Recorrer el ejemplo»), pero no hay dónde publicarla |

Costos incurridos: **ninguno**. Límite verificado hoy (documentación oficial de Vercel, 3-oct-2026): los cron jobs de Hobby son **una vez al día** y los más frecuentes hacen fallar el despliegue; Pro admite por minuto. `vercel.json` es compatible con Hobby (6 tareas diarias); el reintento de correo cada pocos minutos necesita Pro o un planificador externo. Tarifas de Supabase, Resend y Mercado Pago: no consultadas.

## 6. Material comercial
`public/og.png` (1200×630, hecho con la UI real), capturas limpias, tres textos cortos con variante de prelanzamiento y guion de demo de 30–45 s en `docs/promo/`. No se publicó ni se contactó a nadie.

## 7. Qué necesito de ti (solo lo indispensable)
1. **Un alojamiento autorizado para las pruebas.** Instala su CLI e inicia sesión **en tu terminal** (la sesión queda en tu Mac, no en el chat): p. ej. `npm i -g vercel` y `vercel login`; avísame y yo hago el enlace, las variables de nombre no secreto y el despliegue. Decide también el plan: en Hobby los jobs son diarios (correo con reintentos solo diarios); Pro o un planificador externo exigen un gasto o una cuenta nueva que no contrato sin tu decisión.
2. **Base y almacenamiento de pruebas:** proyecto de Supabase de pruebas con bucket privado. `supabase login` en tu terminal, o crea el proyecto y pega las claves **solo en el panel del alojamiento** (Settings → Environment Variables), nunca en el chat.
3. **Correo:** clave de Resend con remitente verificado, en las variables del alojamiento (`RESEND_API_KEY`, `MAIL_FROM`), y la **dirección de pruebas** a la que puedo enviar; tú confirmas qué correos llegaron.
4. **Mercado Pago:** cuando exista la URL HTTPS, registra `https://<origen>/api/webhooks/mercadopago` en Tus integraciones → Webhooks (modo de pruebas, evento Pagos) y guarda la clave secreta como `MP_WEBHOOK_SECRET` en el alojamiento; completa un pago aprobado y uno rechazado con el comprador de prueba.
5. **Negocio (para abrir):** `BUSINESS_*` reales, tratamiento de impuestos, política de reembolsos y retención, revisión legal, nombre y dominio definitivos y credenciales live en un proyecto de producción nuevo y limpio.
