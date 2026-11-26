import type { MetadataRoute } from "next";
import { indexable, siteOrigin } from "@/server/launch";

export const dynamic = "force-dynamic";
const PATHS = ["/", "/ejemplo", "/ayuda", "/legal/privacidad", "/legal/terminos", "/legal/reembolsos", "/legal/cookies"];
export default function sitemap(): MetadataRoute.Sitemap {
  if (!indexable()) return [];
  return PATHS.map((p) => ({ url: `${siteOrigin()}${p === "/" ? "" : p}` }));
}
