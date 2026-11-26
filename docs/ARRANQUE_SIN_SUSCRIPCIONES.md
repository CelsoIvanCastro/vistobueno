# Arranque sin suscripciones — 3 de octubre de 2026

Decisión del usuario: usar servicios gratuitos hasta que los ingresos cubran los costos. No hay autorización para planes pagados, pruebas con cobro posterior, recargas automáticas ni compras de dominios. La propuesta anterior de Vercel Pro + Supabase Pro no es un requisito para continuar.

## Ruta propuesta, todavía sin desplegar

- Netlify Free para alojamiento comercial, conservando Next.js. Su adaptador documenta soporte para App Router, Route Handlers y next/after; verificar el proyecto desplegado y sustituir la programación de vercel.json. No subir esta app dinámica mediante una simple exportación estática.
- Supabase Free para base y archivos privados existentes de pruebas. Mantener separación entre pruebas y producción. El límite de archivos gratuito de 1 GB es compartido: no abrir ventas que prometan 2 GB por cliente sin adaptar cuotas, texto comercial y límites de la base. Una beta reducida necesita un límite global y control de altas, no solo cuotas individuales menores.
- Resend Free dentro de sus límites. El remitente actual solo permite probar con el correo propietario: resolver un dominio de envío verificado antes de abrir registro a clientes. No quitar la verificación de correo como atajo.
- Mercado Pago mantiene sus comisiones por operación; infraestructura gratuita no significa cobros sin comisión. Sigue pendiente completar y comprobar webhook y recorrido externo de prueba antes de activar live.

Netlify Free incluye 300 créditos de infraestructura mensuales y pausa al agotarlos; no son los créditos de Codex. No habilitar extras o recargas. Una beta gratuita no tiene garantizada disponibilidad ilimitada. No migrar a pago automáticamente al recibir ingresos: presentar primero costo y pedir autorización.

## Estado

Cuenta Netlify creada con autorización expresa del usuario para los términos: equipo VistoBueno, identificador celsoivan2007, plan Free confirmado, 300 créditos de infraestructura y sin tarjeta guardada. Se preparó netlify.toml y se excluyó .netlify del control de versiones. No se migró todavía el alojamiento ni se modificaron cuotas; no hubo contrataciones pagadas. La aplicación sigue local y el informe R8 conserva las pruebas realizadas y los bloqueos de lanzamiento.

Fuentes: https://www.netlify.com/pricing/ · https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/ · https://docs.netlify.com/build/functions/scheduled-functions/ · https://supabase.com/docs/guides/platform/billing-on-supabase

## Despliegue inicial

Netlify CLI autorizado por el usuario. Proyecto creado: `vistobueno-pruebas`, ID `e729bbda-d24c-4bfb-a1d5-53db406193b6`. Despliegue `6ac193001b2c692ab72d9f3f` compilado y subido correctamente. URL asignada: https://vistobueno-pruebas.netlify.app. Se cargaron 18 variables de PRUEBAS desde archivo privado externo al repositorio, sin credenciales de migración. APP_ENV=development, MP_MODE=test, correo limitado al propietario y PURGE_ENABLED=false.

Estado de acceso: Netlify lo creó privado; HTTP externo devuelve 401 de protección de equipo, aún no es acceso público. Pendientes: confirmar cambio de visibilidad, comprobar salud y recorrido en URL remota. No afirmar que el sitio ya funciona para público ni que esté listo para vender. Los jobs de vercel.json no se ejecutan en Netlify: falta configurar y probar su programación. No se contrataron planes ni se hicieron cobros; el despliegue consume la cuota gratuita de infraestructura de Netlify.
