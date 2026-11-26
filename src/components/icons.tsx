import type { SVGProps } from "react";

// Un solo sistema de iconos: trazo 1.75, esquinas redondeadas, retícula 20×20, hereda `currentColor`. Decorativos (aria-hidden):
// el significado siempre va en el texto vecino.
const base = { viewBox: "0 0 20 20", width: 20, height: 20, fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
type P = SVGProps<SVGSVGElement>;

export const IconCheck = (p: P) => <svg {...base} {...p}><path d="M4 10.5l4 4 8-9" /></svg>;
export const IconComment = (p: P) => <svg {...base} {...p}><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h9A1.5 1.5 0 0 1 16 5.5v6a1.5 1.5 0 0 1-1.5 1.5H9l-3.5 3v-3h0A1.5 1.5 0 0 1 4 11.5z" /></svg>;
export const IconVersions = (p: P) => <svg {...base} {...p}><rect x="7" y="3.5" width="9" height="11" rx="2" /><path d="M4 7v7.5A2 2 0 0 0 6 16.5h7" /></svg>;
export const IconLink = (p: P) => <svg {...base} {...p}><path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2l-.8.8" /><path d="M11.5 8.5a3 3 0 0 0-4.2 0L5 10.8A3 3 0 0 0 9.2 15l.8-.8" /></svg>;
export const IconUpload = (p: P) => <svg {...base} {...p}><path d="M10 13V4.5M6.5 8L10 4.5 13.5 8" /><path d="M4 13.5v1A1.5 1.5 0 0 0 5.5 16h9a1.5 1.5 0 0 0 1.5-1.5v-1" /></svg>;
export const IconPlay = (p: P) => <svg {...base} {...p}><path d="M7 4.5v11l8.5-5.5z" /></svg>;
export const IconPause = (p: P) => <svg {...base} {...p}><path d="M7 4.5v11M13 4.5v11" /></svg>;
export const IconReplay = (p: P) => <svg {...base} {...p}><path d="M4.5 10a5.5 5.5 0 1 0 1.8-4.1" /><path d="M4 3.8v3.4h3.4" /></svg>;
export const IconArrow = (p: P) => <svg {...base} {...p}><path d="M4 10h11M11 5.5l4.5 4.5-4.5 4.5" /></svg>;
export const IconClock = (p: P) => <svg {...base} {...p}><circle cx="10" cy="10" r="6.5" /><path d="M10 6.5V10l2.5 1.5" /></svg>;
