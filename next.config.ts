import type { NextConfig } from "next";

const config: NextConfig = {
  // *.nosync: iCloud Drive (Escritorio/Documentos) no sincroniza estas carpetas; sincronizar .next crea copias « 2» y rompe la caché.
  // NEXT_DIST_DIR permite compilar/probar sin pisar el servidor de desarrollo abierto (comparten el directorio por defecto).
  distDir: process.env.NEXT_DIST_DIR ?? ".next.nosync",
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  serverExternalPackages: ["sharp", "pg"],
  // El despliegue se compila en macOS pero corre en Linux x64 (Netlify): sharp necesita sus binarios de Linux dentro del paquete.
  // Antes de desplegar: scripts/netlify-prepare.sh los instala (sin guardarlos en package.json).
  outputFileTracingIncludes: { "/*": ["./node_modules/@img/sharp-linux-x64/**/*", "./node_modules/@img/sharp-libvips-linux-x64/**/*"] },
};

export default config;
