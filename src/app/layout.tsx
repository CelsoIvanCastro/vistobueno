import type { Metadata } from "next";
import { indexable, siteOrigin } from "@/server/launch";
import "./globals.css";

const TITLE = "VistoBueno · Tus clientes revisan, comentan y aprueban cada diseño en un solo enlace";
const DESCRIPTION = "Sube una imagen con su texto, compártela con tu cliente por enlace, recibe comentarios y conserva la aprobación de cada versión.";
const OG = { url: "/og.png", width: 1200, height: 630, alt: "VistoBueno: una pieza de ejemplo con su comentario y la versión aprobada" };

// La indexación depende del entorno real (APP_ENV): un entorno de pruebas sale con noindex (además de X-Robots-Tag en proxy.ts).
export function generateMetadata(): Metadata {
  const index = indexable();
  return {
    metadataBase: new URL(siteOrigin()),
    title: { default: TITLE, template: "%s · VistoBueno" },
    description: DESCRIPTION,
    robots: { index, follow: index },
    openGraph: { type: "website", locale: "es_MX", siteName: "VistoBueno", title: TITLE, description: DESCRIPTION, images: [OG] },
    twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: [OG.url] },
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-MX">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
