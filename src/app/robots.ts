import type { MetadataRoute } from "next";
import { indexable, siteOrigin } from "@/server/launch";

// Se evalúa en cada petición: un entorno de pruebas nunca se ofrece a los buscadores (y /app, /review, /r quedan fuera siempre).
export const dynamic = "force-dynamic";
export default function robots(): MetadataRoute.Robots {
  if (!indexable()) return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/app", "/review", "/r/", "/api/", "/dev", "/restablecer"] },
    sitemap: `${siteOrigin()}/sitemap.xml`,
  };
}
