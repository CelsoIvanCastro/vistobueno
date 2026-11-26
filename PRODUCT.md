# Product

<!-- impeccable:product-schema 1 -->

> Registro inferido del encargo del propietario (`Prompt_Claude_VistoBueno_Diseno_Despliegue_Lanzamiento.md`) y del repositorio; no hubo entrevista (el encargo ya fija público, alcance y dirección). Los hechos inferidos están marcados «(inferido)».

## Platform

web

## Users
Diseñadores independientes, community managers y agencias pequeñas que envían piezas gráficas (imagen + texto) a sus clientes y necesitan conservar los comentarios y la aprobación de cada versión. Segundo público, sin cuenta ni pago: el cliente revisor, que abre un enlace, comenta y decide desde el móvil o el escritorio.

## Product Purpose
Compartir una pieza por enlace, recibir comentarios junto a la pieza y conservar la decisión (aprobar o solicitar cambios) ligada a la versión exacta que se revisó. Éxito: el diseñador deja de perseguir aprobaciones por chat y puede mostrar qué versión aprobó quién y cuándo.

## Positioning
La aprobación queda atada a una versión inmutable con su título, imagen, texto, comentarios y decisión (historial por versión), y el cliente revisa sin comprar un asiento. No es firma electrónica ni identidad verificada: el nombre del revisor es declarado.

## Operating Context
Flujo: crear proyecto por cliente → subir pieza (JPEG/PNG/WebP, hasta 4 MiB) → publicar versión → compartir enlace de revisión (30 días, revocable) → comentarios/decisión → nueva versión. Mercado México: precio en MXN, pago con Mercado Pago, español (es-MX).

## Capabilities and Constraints
- Plan único MXN 249 finales por 30 días, pago único, renovación voluntaria; prueba de 7 días sin tarjeta, una vez por cuenta. Límites: 5 proyectos activos, 100 piezas nuevas por periodo, 2 GB, 20 versiones por pieza (fuente de verdad: `src/lib/limits.ts`).
- Stack fijo: Next.js/React/Tailwind, PostgreSQL, Better Auth, Mercado Pago, Supabase Storage (adaptador). Sin IA, sin analítica ni terceros en el navegador.
- Marca provisional («VistoBueno»): no se afirma registro ni disponibilidad.
- Indeciso (no inventar): datos del responsable (`BUSINESS_*`), tratamiento fiscal, política definitiva de reembolsos/retención, dominio.

## Brand Commitments
Dirección vinculante del propietario (ronda 6, sustituye a la ronda anterior de marfil y cobalto): editorial tecnológica, precisa y expresiva; hero y cierre en tinta/carbón (#111316), blanco cálido (#F6F4EF), grises neutros y lima suave (#D9FF66) como acento con texto oscuro encima; zonas de trabajo claras; verdes/ámbar/rojos solo semánticos y acompañados de texto o icono; máximo dos familias tipográficas; titular orientativo «Del primer diseño al visto bueno»; CTA «Probar gratis» solo cuando registro y prueba funcionen, y «Ver cómo funciona» como secundario (en prelanzamiento, una acción útil que sí funcione).

## Evidence on Hand
Proyecto de ejemplo funcional con piezas ficticias («Café Brasa», `src/lib/example-art.ts`, ruta `/ejemplo`). **No hay** testimonios, logos de clientes, métricas de uso, reseñas ni certificaciones: no se inventan. Las capturas y textos de promoción usan solo datos ficticios identificados como ejemplo.

## Product Principles
- Cada decisión mira a una versión concreta: título, imagen, texto, comentarios y estado nunca se mezclan entre versiones.
- Decir solo lo que el producto hace hoy; el estado (prueba, pago, prelanzamiento) se muestra tal cual es.
- Para el cliente revisor, cero fricción: sin cuenta, legible en móvil, acciones claras.
- El precio final y los límites están a la vista, sin letra pequeña ni renovación oculta.

## Accessibility & Inclusion
Contraste ≥ 4.5:1 en texto, foco visible, teclado completo, estados que no dependan solo del color, `prefers-reduced-motion` respetado, formularios con etiquetas. No se declara certificación de accesibilidad.
