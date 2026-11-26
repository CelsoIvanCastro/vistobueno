// Diseños ficticios propios (SVG generado aquí) para el ejemplo público y el proyecto de ejemplo.
// No son de ningún cliente real ni de terceros.
export type ExampleVariant = 1 | 2;

export const EXAMPLE_TEXT: Record<ExampleVariant, string> = {
  1: "Temporada de otoño en Café Brasa: 2x1 en bebidas calientes.",
  2: "Temporada de otoño en Café Brasa: 2x1 en bebidas calientes, de lunes a jueves.",
};

export function exampleSvg(v: ExampleVariant): string {
  const bg = v === 1 ? "#f4e3cf" : "#efd9bf";
  const sub = v === 1 ? "2x1 en bebidas calientes" : "2x1 · lunes a jueves";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000" viewBox="0 0 800 1000">
<rect width="800" height="1000" fill="${bg}"/>
<circle cx="640" cy="170" r="120" fill="#b5532a" opacity=".9"/>
<circle cx="640" cy="170" r="70" fill="${bg}"/>
<rect x="60" y="640" width="680" height="12" rx="6" fill="#3a2a1d"/>
<text x="60" y="360" font-family="Georgia, serif" font-size="96" font-weight="700" fill="#3a2a1d">Café</text>
<text x="60" y="460" font-family="Georgia, serif" font-size="96" font-weight="700" fill="#b5532a">Brasa</text>
<text x="60" y="560" font-family="Helvetica, Arial, sans-serif" font-size="40" fill="#3a2a1d">Temporada de otoño</text>
<text x="60" y="740" font-family="Helvetica, Arial, sans-serif" font-size="52" font-weight="700" fill="#3a2a1d">${sub}</text>
<text x="60" y="920" font-family="Helvetica, Arial, sans-serif" font-size="26" fill="#6b5645">Diseño de ejemplo · no es un cliente real</text>
</svg>`;
}

export const exampleDataUri = (v: ExampleVariant) => `data:image/svg+xml;utf8,${encodeURIComponent(exampleSvg(v))}`;
