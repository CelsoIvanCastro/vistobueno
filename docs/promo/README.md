# Material de lanzamiento orgánico — VistoBueno (ronda 6)

Listo para que **tú** lo publiques en tus canales. No se envió nada a nadie, no hay anuncios ni mensajes masivos y no se añadió ningún rastreador o analítica a la web. Todo sale del diseño real, con datos ficticios etiquetados como ejemplo.

## Qué hay aquí
| Archivo | Contenido |
|---|---|
| `../../public/og.png` (1200×630) | Imagen social (Open Graph / Twitter) que ya referencia la web. Fuente editable: `og-source.html` + `capturas/escena-hero.png`. |
| `capturas/landing-escritorio.png`, `landing-movil.png` | Primera pantalla a 1440 y 390 px, con la escena en su estado final (v2 aprobada). |
| `capturas/escena-hero.png` | Recorte de la escena de demostración. |
| `capturas/landing-completa-escritorio.png`, `precio-escritorio.png` | Página completa y bloque de precio. |
| `capturas/ejemplo-escritorio.png` | `/ejemplo` (misma historia, navegable). |
| `capturas/revision-escritorio.png`, `revision-movil.png` | Pantalla de revisión del cliente (v2 aprobada, historial). |

Capturas de una compilación de producción servida en local (sin barra de desarrollo ni aviso de entorno de pruebas). La landing de **prelanzamiento** (sin «Probar gratis») no tiene captura propia: muestra «Recorrer el ejemplo» en su lugar.

## Condición para publicar
Usa los textos A–C solo cuando la web pública esté abierta (`launchState` = `open`: registro y cobro funcionan de verdad). Mientras esté en prelanzamiento, usa únicamente la **variante de prelanzamiento** de cada texto (sin prueba gratis ni precio como oferta disponible). No hay URL pública todavía: `{URL}` es el enlace con etiquetas (abajo) cuando exista.

## Tres textos cortos
**A · El problema**
> Mandas un diseño y el «¿podemos cambiar eso?» llega por tres canales. Meses después nadie sabe qué versión se aprobó.
> VistoBueno: subes la pieza, compartes un enlace, tu cliente comenta junto a la imagen y aprueba una versión concreta, sin crear cuenta.
> 7 días de prueba sin tarjeta; después $249 MXN por 30 días, pago único. {URL}
> *Prelanzamiento:* … Abrimos pronto; mientras tanto puedes recorrer un ejemplo: {URL}

**B · Del primer diseño al visto bueno**
> v1 → «Ajusta el titular» → v2 corregida → aprobada. Cada comentario y cada decisión quedan ligados a su versión. {URL}
> *Prelanzamiento:* Estoy cerrando una forma más ordenada de que tus clientes aprueben diseños. Mira el ejemplo: {URL}

**C · Sin cuentas para tu cliente**
> Tu cliente revisa desde el celular con un enlace que vence a los 30 días y puedes renovar o revocar. Sin cuenta, sin asiento de pago. {URL}
> *Prelanzamiento:* igual, cerrando con «Abrimos pronto».

No añadas testimonios, cifras de clientes, ahorros de tiempo ni promesas de seguridad: la web no los respalda. La aprobación es un registro de la herramienta, no una firma electrónica certificada.

## Guion de demo (30–45 s; pantalla del escritorio o del celular)
1. **0–6 s** · Landing: «Del primer diseño al visto bueno». Se dibuja la palomita.
2. **6–16 s** · La escena: pieza v1 «Café de temporada» → Marta comenta «Ajusta el titular» y pide cambios en la v1.
3. **16–28 s** · Publicas la v2 («2x1 en café, de lunes a jueves»): la v1 queda en el historial.
4. **28–36 s** · Marta aprueba la v2: sello «Aprobada v2» y registro con su nombre y la versión.
5. **36–45 s** · «Ver cómo funciona» → `/ejemplo`; cierra con el precio $249 MXN / 30 días (solo si está abierto) y «Probar gratis».
Locución sugerida: «Cada comentario pertenece a una versión; por eso la aprobación sirve.» Solo el ejemplo ficticio, nunca datos de clientes reales.

## Etiquetado de enlaces (sin rastreadores nuevos)
`{ORIGEN}/?utm_source=linkedin&utm_medium=social&utm_campaign=apertura` — cambia `utm_source` por canal y `utm_campaign` por la acción. **Solo etiqueta la URL: la web no tiene analítica**, así que no se mide nada hasta que decidas añadir una herramienta (decisión de privacidad y consentimiento tuya; hoy no existe ni se carga ninguna). El enlace canónico es `{ORIGEN}/`.
