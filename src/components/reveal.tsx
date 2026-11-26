"use client";

import { useEffect } from "react";

// Entradas discretas al hacer scroll. Los bloques [data-reveal] son VISIBLES por defecto: solo se «arman» (se ocultan)
// los que están por debajo del pliegue cuando el script ya corrió, así que sin JavaScript, con JavaScript tardío o con
// «reducir movimiento» el contenido nunca queda oculto. Una sola vez por bloque; sin observadores al terminar.
export function RevealRoot() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;
    const els = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]"));
    const below = els.filter((el) => el.getBoundingClientRect().top > window.innerHeight * 0.92);
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const el = e.target as HTMLElement;
        requestAnimationFrame(() => el.classList.add("reveal-in"));
        io.unobserve(el);
      }
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    below.forEach((el, i) => { el.classList.add("reveal-armed"); el.style.setProperty("--rd", `${(i % 3) * 60}ms`); io.observe(el); });
    return () => { io.disconnect(); below.forEach((el) => el.classList.remove("reveal-armed", "reveal-in")); };
  }, []);
  return null;
}
