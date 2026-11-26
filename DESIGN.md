# DESIGN.md — VistoBueno (ronda 6)

Fuente de verdad visual: `src/app/globals.css` (tokens `@theme`, componentes `.btn`, `.field`, `.card`, `.badge`, escena y movimiento). Este documento resume lo implementado; si difieren, manda el código. Los pares de contraste se miden en `tests/contrast.test.ts` leyendo esos mismos tokens (no certifica accesibilidad: mide esos pares).

## Dirección: editorial tecnológica, precisa y expresiva
Una herramienta de diseño profesional con identidad propia. Hero y cierre oscuros (tinta) con el producto como protagonista; el resto de la página y todas las zonas de trabajo son claras. Titulares grandes y asimétricos, líneas finas (retícula de 1 px en hero y cierre), una sola marca expresiva: la palomita («visto bueno») que se dibuja una vez en el titular y reaparece enorme en el cierre. Sin testimonios, logotipos, métricas, escasez ni insignias de seguridad. El verde, ámbar y rojo solo tienen significado semántico y siempre van con texto o icono.

## Color (tokens)
| Token | Valor | Uso |
|---|---|---|
| `ink` / `ink-2` / `ink-3` | #111316 / #1a1d22 / #262a31 | fondo de hero, cierre, pie y cabeceras; hover del botón de tinta |
| `paper` / `paper-deep` / `card` | #f6f4ef / #ebe8df / #fdfcf9 | fondo claro / bandas y paneles / tarjetas y campos |
| `muted` / `muted-dark` | #50545c / #a9adb6 | texto secundario sobre claro / sobre tinta (`.on-dark` lo aplica a `.text-muted`) |
| `line` / `line-dark` / `edge` | #dad6ca / #343842 / #7d8089 | divisores / divisores sobre tinta / bordes de controles (≥3:1) |
| `lime` / `lime-deep` / `lime-soft` | #d9ff66 / #c5f23c / #eefcc4 | acento: botón primario, selección, versión activa / hover / aviso destacado |
| `ok`, `warn`, `danger` (+`-bg`) | #17623a, #7a4b00, #a1241a | aprobado, cambios o aviso, error |

Reglas: texto **oscuro** sobre lima, nunca lima como texto sobre claro (sí sobre tinta: titular del hero, precio). Lima no es un color semántico: «aprobado» es siempre verde con texto.

## Tipografía
Dos familias autoalojadas (OFL, `public/fonts`): **Bricolage Grotesque** (titulares, `--font-display`) y **Hanken Grotesk** (texto, `--font-sans`), ambas con soporte completo de español. Escala editorial solo en la landing: `.display` (hero y cierre, hasta 5.25 rem, tracking −0.04 em), `.title-xl`, `.lede`; el panel usa la escala de Tailwind. Titulares con `text-wrap: balance`, cuerpo con `pretty`.

## Componentes y reglas de uso
- **Botones** (`.btn`, alto mínimo 44 px, radio de control 10 px): `primary` (lima, borde tinta), `secondary` (contorno), `ink`, `danger`, `quiet`; `btn-lg` en hero y precio. Sobre tinta (`.on-dark`) el borde y el foco pasan a lima/paper. Respuesta al pulsar: `scale(.97)` en 140 ms; los `:hover` solo bajo `(hover: hover) and (pointer: fine)`.
- **Campos** (`.field`): borde `edge`, foco con anillo lima de 4 px + borde tinta. **Tarjetas** (`.card`, radio 16 px, `shadow-soft`); **paneles** grandes con radio 24 px. Sombras: contacto + elevación (`shadow-soft`, `shadow-lift`), siempre con desplazamiento y desenfoque; nada de sombras duras.
- **Estados** (`StatusBadge`): borrador (borde discontinuo, gris), en revisión (tinta), cambios solicitados (ámbar), aprobado (verde); nunca solo color.
- **Cabeceras** de sitio, panel y revisión: tinta con el sello lima. **Pie** tinta, con datos del responsable solo desde configuración (si faltan, lo dice).
- **Iconos**: un único sistema en `components/icons.tsx` (trazo 1.75, esquinas redondeadas, rejilla 20×20, decorativos).
- **Foco**: 3 px tinta sobre claro, lima sobre oscuro. Objetivos táctiles ≥44 px.

## Movimiento (todo en `globals.css`, variables `--dur-*`)
| Uso | Duración | Curva |
|---|---|---|
| Botones, enlaces, campos | 140 ms (`--dur-press`) | `--ease-out` (cubic-bezier .23,1,.32,1) |
| Entradas de bloques al hacer scroll, paneles, píldoras | 300 ms (`--dur-panel`) | ease-out, una vez |
| Cambios de escena de la demostración | 560 ms (`--dur-scene`) | ease-out; opacidad + traslación 8 px + desenfoque 2 px |
Principios: solo `transform`/`opacity`/`filter` (las capas de la escena ocupan su espacio desde el inicio: sin saltos de diseño); todo es visible por defecto y el movimiento lo añade JavaScript (`RevealRoot` solo «arma» lo que está bajo el pliegue); `prefers-reduced-motion` muestra el estado final y quita traslaciones; sin bucles, sin secuestro de scroll, sin dependencia del hover. La marca de verificación del titular se dibuja una vez (620 ms).

## Escena del hero (`components/review-scene.tsx`, historia en `lib/demo-story.ts`)
Una sola historia con datos ficticios: v1 → comentario «Ajusta el titular» → v2 corregida → aprobación de la v2. Se reproduce una vez al entrar en pantalla (pausa si sale de vista o se oculta la pestaña); los cuatro pasos son botones, hay pausa/reanudar/ver de nuevo, el texto del paso es una región `aria-live` solo tras interactuar. Reducir movimiento → estado final y pasos a mano. Sin JavaScript: fase 0 con pasos como texto (y `<noscript>` fuerza el estado final). Móvil: misma escena en columna única. La aprobación solo existe en la fase 3 y solo de la versión 2 con su título (`tests/demo-story.test.ts`). La escena es estática: no llama a rutas de aprobación, pago ni correo (`tests/static.test.ts`).

## Qué no cambia el diseño
Autorización, exposición de archivos privados, idempotencia, cuotas y cálculo de precios en servidor. El precio (MXN 249, 30 días, pago único) y los límites salen siempre de `src/lib/limits.ts`.
