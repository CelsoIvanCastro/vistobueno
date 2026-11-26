# Recorrido en navegador real: títulos e historial (G01 / G02)

Fecha: 3 de octubre de 2026. Navegador integrado de la app (Chromium). Datos ficticios; PostgreSQL de desarrollo con las migraciones 0011–0014 aplicadas **sobre una base ya existente** (0015 se añadió después del recorrido y se cubre con PostgreSQL real en `tests/legacy-titles.test.ts`) (actualización real, sin errores).

- **Dos sesiones separadas:** propietario en `http://localhost:3000` y revisor en `http://127.0.0.1:3000` (jarras de cookies independientes).
- **Revisor a 375 px (móvil)**, solo teclado para firmar con nombre, escribir el comentario, aprobar y abrir «Versión 1» (Tab/Enter; foco visible `:focus-visible` comprobado en cada paso). Sin desbordamiento horizontal (documento 375/375).
- Capturas inspeccionadas durante el recorrido (no se guardan como archivos: el navegador integrado solo las devuelve a la conversación); lo observado se registró por DOM abajo.

## Escenario G02 (datos nuevos)
1. v1 publicada: título «Oferta original v1», cuerpo «Cuerpo original v1», imagen naranja, **texto alternativo vacío**.
2. El revisor **aprueba v1 con comentario** («APROBADO: usar el viernes, no antes.»).
3. El propietario publica v2: título «Oferta nueva v2 SIN APROBAR», cuerpo «Cuerpo nuevo v2», imagen azul.

| Vista del revisor | Encabezado | Estado | Texto alternativo de la imagen | Cuerpo | Decisiones / comentarios |
|---|---|---|---|---|---|
| Vigente (v2) | Oferta nueva v2 SIN APROBAR | En revisión | «Imagen de Oferta nueva v2 SIN APROBAR, versión 2 (sin descripción)» | Cuerpo nuevo v2 | «Todavía nadie ha decidido sobre esta versión» |
| `?v=1` (histórica, por teclado) | **Oferta original v1** | **Aprobado** | «Imagen de **Oferta original v1**, versión 1 (sin descripción)» | Cuerpo original v1 | «Revisora ficticia: Aprobó (decisión vigente)» + el comentario de aprobación |

- En la vista histórica aparece el aviso «Estás viendo la versión 1, que ya no es la vigente» y **no hay formularios** para comentar o decidir (no se puede aprobar una versión obsoleta).
- Base de datos: v2 sin ninguna decisión; una sola decisión (v1) con su comentario.
- Vista del propietario: cada versión muestra «Título de esta versión», su imagen con el alt de **esa** versión y sus decisiones.

## Escenario G01 (versión heredada sin título)
Pieza con una versión publicada cuyo título es NULL (simula una versión anterior a 0011 con borrador abierto; el título de trabajo de la pieza era «Titulo de trabajo PRIVADO heredado»):
- Revisor (lista y detalle): **«Título histórico no disponible»**; el texto «PRIVADO» no aparece en ninguna parte del HTML.
- Propietario: ve su título de trabajo en el encabezado y, en la versión 1, «Título de esta versión: Título histórico no disponible».

## Límites
Un solo motor (Chromium del panel), sin lector de pantalla, sin Safari/Firefox. La transición completa «v1 publicada + v2 borrador → 0011/0012 → publicar v2 intacta → aprobar → v3 privada» se verifica con PostgreSQL real en `tests/legacy-titles.test.ts` (no en el navegador).
