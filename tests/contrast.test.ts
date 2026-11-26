import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Los pares se leen de los tokens reales de globals.css: si un color cambia, esta prueba lo mide de nuevo.
// WCAG 2.x: texto normal >= 4.5, componentes de UI y texto grande >= 3. No certifica accesibilidad: mide solo estos pares.
const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
const tok = (name: string) => {
  const m = css.match(new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`token --color-${name} no encontrado en globals.css`);
  return m[1];
};
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// «#hex» literal o nombre de token
const c = (v: string) => (v.startsWith("#") ? v : tok(v));

const text: [string, string, string][] = [
  ["texto principal", "ink", "paper"], ["texto principal en tarjeta", "ink", "card"], ["texto principal en panel profundo", "ink", "paper-deep"],
  ["texto secundario sobre fondo", "muted", "paper"], ["texto secundario sobre tarjeta", "muted", "card"], ["texto secundario sobre panel profundo", "muted", "paper-deep"],
  ["botón primario (texto oscuro sobre lima)", "ink", "lime"], ["botón primario hover", "ink", "lime-deep"], ["selección y enlace en hover", "ink", "lime"], ["fondo de aviso destacado", "ink", "lime-soft"],
  ["botón de tinta", "paper", "ink"], ["botón de tinta hover", "paper", "ink-3"],
  ["botón peligro", "#ffffff", "danger"], ["botón peligro hover", "#ffffff", "#82190f"],
  ["hero: texto principal", "paper", "ink"], ["hero: texto secundario", "muted-dark", "ink"], ["hero: titular lima", "lime", "ink"], ["panel oscuro: secundario", "muted-dark", "ink-2"],
  ["pasos del hero inactivos", "muted-dark", "ink"],
  ["insignia en revisión", "ink", "card"], ["insignia borrador", "muted", "card"],
  ["insignia aprobado", "ok", "ok-bg"], ["aprobado sobre tarjeta", "ok", "card"], ["aviso de éxito", "ok", "ok-bg"],
  ["insignia cambios / avisos", "warn", "warn-bg"], ["error", "danger", "danger-bg"], ["error sobre tarjeta", "danger", "card"], ["error sobre fondo", "danger", "paper"],
  ["marcador de posición", "#666a73", "card"],
];
// Componentes de interfaz y texto grande (≥ 3:1). El borde del botón secundario sobre oscuro es paper al 45 % sobre ink (≈ #787a79).
const ui: [string, string, string][] = [
  ["borde de campos", "edge", "card"], ["borde de campos sobre fondo", "edge", "paper"],
  ["borde del botón primario", "ink", "lime"], ["botón secundario sobre oscuro", "#787a79", "ink"],
  ["barra de uso", "ink", "line"], ["barra de uso llena", "warn", "line"],
  ["foco sobre claro", "ink", "paper"], ["foco sobre oscuro", "lime", "ink"],
  ["icono de aprobación (blanco sobre verde)", "#ffffff", "ok"],
];

describe("contraste de color (WCAG 2.x, tokens de globals.css)", () => {
  for (const [name, fg, bg] of text) it(`texto: ${name} ${fg} sobre ${bg} >= 4.5`, () => expect(ratio(c(fg), c(bg)), `${ratio(c(fg), c(bg)).toFixed(2)}`).toBeGreaterThanOrEqual(4.5));
  for (const [name, fg, bg] of ui) it(`componente: ${name} ${fg} sobre ${bg} >= 3`, () => expect(ratio(c(fg), c(bg)), `${ratio(c(fg), c(bg)).toFixed(2)}`).toBeGreaterThanOrEqual(3));
});
