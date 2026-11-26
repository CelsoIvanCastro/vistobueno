# VistoBueno (nombre provisional)

Un diseñador sube una imagen con su texto, la comparte con su cliente por un enlace, recibe comentarios, publica correcciones y conserva la aprobación de cada versión. Plan único de MXN 249 por 30 días, pago único (sin renovación automática) con Mercado Pago, y prueba de 7 días sin tarjeta.

Estado real, decisiones y pendientes: **[docs/ENTREGA.md](docs/ENTREGA.md)**. Es un MVP funcional; está desplegado en Netlify en prelanzamiento (registro y compra cerrados hasta cerrar sus dependencias externas). Diseño, lanzamiento y pendientes externos: **[docs/LANZAMIENTO_VISTOBUENO.md](docs/LANZAMIENTO_VISTOBUENO.md)**; rediseño de la ronda 6: **[docs/REDISENO_RONDA6.md](docs/REDISENO_RONDA6.md)**. El **resultado vigente de las pruebas y de la verificación con proveedores** (los conteos viven solo en `docs/LANZAMIENTO_VISTOBUENO.md`) y la matriz de lo que sigue pendiente están en ese último documento.

## Abrirlo en local

Requisitos: Node 24, npm. No necesita Docker ni cuentas externas (usa un PostgreSQL real local).

```bash
npm install
npm run db:dev        # terminal 1: PostgreSQL local (dejar abierto) → localhost:54329
npm run db:migrate    # aplica migraciones; en una base nueva de desarrollo la declara 'development' y crea el simulador de pago
npm run dev           # terminal 2: http://localhost:3000
```

1. Crea una cuenta en `/registro`. Como no hay correo configurado, el mensaje de verificación **no se envía a nadie**: ábrelo en `http://localhost:3000/dev/outbox` y pulsa el enlace (estado `stored` en la cola; si no te llega un correo real, `/reenviar` lo vuelve a pedir). Estas herramientas `/dev/*` solo existen en desarrollo y con `APP_URL` en localhost.
2. Crea un proyecto y una pieza, publícala y crea el enlace de revisión (se muestra una sola vez). Ábrelo en otro navegador o en una ventana privada: ese es el cliente.
3. «Cuenta y pagos → Renovar 30 días» abre un **simulador local** (no es Mercado Pago) que envía un webhook firmado a la propia app.
4. Opcional: `npm run db:seed` crea un propietario ficticio verificado (imprime su contraseña aleatoria; se niega a correr en producción).

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run build` / `npm start` | Compila y sirve en modo producción local |
| `npm test` | Pruebas con PostgreSQL real temporal: dominio, concurrencia, migraciones (instalación limpia y actualización), contraste y comprobaciones estáticas |
| `npm run test:e2e` | Compila y ejecuta las pruebas HTTP contra la app compilada (varios «navegadores» con cookies separadas, proveedor de correo falso local). No lo corras con `npm run dev` abierto: comparten `.next.nosync` |
| `npm run lint` · `npm run typecheck` | ESLint y TypeScript |
| `npm run jobs -- <uploads\|storage-retry\|reconcile\|notices\|purge\|mail\|housekeeping>` | Tareas de mantenimiento; necesitan las mismas variables de entorno que la app (ninguna está programada todavía; `mail` pide un planificador de pocos minutos) |
| `npm run mp:check` | Comprueba (sin imprimir secretos) configuración de prueba, identidad (`test_user` + vendedor) y creación de una preferencia, **en ese orden y deteniéndose ante el primer fallo (salida ≠ 0)**; no hace pagos y nunca declara validación integral. **Crea una preferencia real en la API de Mercado Pago (modo prueba)**. `npm run dev:mp` arranca la app con esa configuración. Ver `docs/MERCADOPAGO_PRUEBAS.md` |
| `npm run db:declare-env -- <development\|production> --confirm` | Declara **una sola vez** el entorno de una base (nunca sobrescribe; producción exige una base sin datos de prueba). Sin declarar, la app responde 503 |
| `npm run ops:metrics` | Métricas agregadas del servicio (sin datos personales) |
| `npm run db:backup-check` | Comprueba en desarrollo una copia/restauración física del clúster |

> **Carpetas sincronizadas (iCloud):** si el proyecto está en el Escritorio o Documentos de un Mac con iCloud Drive, los datos locales y la compilación van a `.data.nosync` y `.next.nosync` (iCloud ignora `*.nosync`). Sin eso, iCloud crea copias « 2» y rompe la compilación; lo ideal es mantener el proyecto fuera de carpetas sincronizadas.

Variables de entorno: ver `.env.example` (solo nombres). Sin definir nada, todo corre en modo desarrollo.
