# Registro de progreso (para retomar)

Última actualización: 3 de octubre de 2026.

**Hecho:** esquema + migraciones `db/migrations/0001`–`0016`, dominio (`src/server/*`), rutas HTTP, pantallas públicas/propietario/revisor, simulador local de pago, scripts (`seed`, `jobs`, `metrics`, `backup-check`, `declare-env`, `run-vitest`, `close-scan`, `mp-check`), pruebas de dominio y HTTP (conteo vigente en `docs/REDISENO_RONDA6.md`), README y `docs/ENTREGA.md`.

**Revisiones independientes:** ronda 1 (R1–R9), 2 (F01–F12), 3 (G01–G05), 4 (H01–H03): `docs/CORRECCIONES_REVISION_2026-10-02.md`, `…_ACTUALIZADA_…`, `CORRECCIONES_RONDA3.md`, `CORRECCIONES_RONDA4.md`. Todo corregido y verificado **en local**; nada contra proveedores externos. Estado: listo para validación externa, no para ventas.

**Ronda 9 (6-oct-2026):** producción separada (Supabase de producción, secretos propios) desplegada en Netlify en prelanzamiento con tareas programadas reales; sandbox público idéntico verificado de extremo a extremo; apertura bloqueada por dominio/correo, Mercado Pago live y datos del responsable. Ver `docs/LANZAMIENTO_VISTOBUENO.md`.

**Ronda 8 (3-oct-2026):** infraestructura real de pruebas (Supabase con bucket privado, proyecto Vercel con variables), migraciones seguras, TLS verificado, barrera de destinatarios, P3 sin JS, respaldo/restauración y recorrido de humo 58/58. **Despliegue de producción de Vercel denegado por permisos de la sesión: pendiente de aprobación.** Ver `docs/LANZAMIENTO_VISTOBUENO.md`.

**Ronda 6 (3-oct-2026):** rediseño premium (tinta/blanco cálido/lima, escena animada del hero, `docs/REDISENO_RONDA6.md`); aún sin despliegue ni integraciones externas (sin acceso a hosting).

**Ronda de diseño y lanzamiento (3-oct-2026, anterior):** J01–J04 cerrados; rediseño completo (`DESIGN.md`, `PRODUCT.md`), estado de lanzamiento test/prelaunch/open, noindex del entorno de pruebas, `/api/health`, SEO y material promocional en `docs/promo/`. **Nada desplegado**: ver `docs/LANZAMIENTO_VISTOBUENO.md` (matriz de verificación y pendientes del propietario).

**Siguiente etapa (externa):** URL HTTPS de pruebas del usuario + webhook de Mercado Pago (`docs/MERCADOPAGO_PRUEBAS.md`), pago de prueba aprobado/rechazado y devolución, correo real recibido con reintentos y planificador de `mail`, bucket privado y base del proveedor, tareas programadas, HTTPS/cookies, y configuración comercial/legal.

**Retomar:** `npm install && npm run db:dev` (terminal 1), `npm run db:migrate && npm run dev` (terminal 2). Pruebas: `npm test` y `npm run test:e2e` (con `npm run dev` apagado). Usar los scripts de npm (pasan por el envoltorio que valida cierre, señales y reporte).
