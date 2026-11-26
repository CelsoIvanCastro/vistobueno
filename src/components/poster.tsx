import { STORY, type Version } from "@/lib/demo-story";

// Cartel ficticio de «Café Brasa» dibujado en SVG propio (sin imágenes de terceros). La versión 2 corrige el titular.
export function Poster({ version, className }: { version: Version; className?: string }) {
  const v2 = version === 2;
  return (
    <svg role="img" aria-label={`Cartel ficticio de Café Brasa, versión ${version}: ${STORY.versions[version].title}`} viewBox="0 0 400 500" className={className}>
      <rect width="400" height="500" fill={v2 ? "#efd6b8" : "#f2e2cc"} />
      <circle cx="318" cy="92" r="60" fill="#b5532a" />
      <circle cx="318" cy="92" r="33" fill={v2 ? "#efd6b8" : "#f2e2cc"} />
      <text x="28" y="52" fontFamily="Georgia, serif" fontSize="22" fontWeight="700" fill="#3a2a1d" letterSpacing="1">CAFÉ BRASA</text>
      {v2 ? (
        <>
          <text x="28" y="232" fontFamily="Georgia, serif" fontSize="76" fontWeight="700" fill="#b5532a">2x1</text>
          <text x="28" y="288" fontFamily="Georgia, serif" fontSize="36" fontWeight="700" fill="#3a2a1d">en café,</text>
          <text x="28" y="330" fontFamily="Georgia, serif" fontSize="36" fontWeight="700" fill="#3a2a1d">de lunes a jueves</text>
        </>
      ) : (
        <>
          <text x="28" y="262" fontFamily="Georgia, serif" fontSize="50" fontWeight="700" fill="#3a2a1d">Café de</text>
          <text x="28" y="318" fontFamily="Georgia, serif" fontSize="50" fontWeight="700" fill="#3a2a1d">temporada</text>
        </>
      )}
      <rect x="28" y="372" width="344" height="6" rx="3" fill="#3a2a1d" />
      <text x="28" y="412" fontFamily="Helvetica, Arial, sans-serif" fontSize="18" fill="#3a2a1d">Bebidas calientes · otoño</text>
      <text x="28" y="472" fontFamily="Helvetica, Arial, sans-serif" fontSize="13" fill="#6b5645">Diseño de ejemplo · no es un cliente real</text>
    </svg>
  );
}
