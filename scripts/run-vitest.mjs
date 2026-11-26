// Ejecuta vitest y decide el código de salida según TODO lo que debe terminar bien: las pruebas Y la finalización.
//
// Mecanismo (Vitest 5.0.3): al cerrar, Vitest marca `process.exitCode = 1` si falló un `globalTeardown` o el cierre del pool
// y solo IMPRIME «error during close» (el reporte JSON ya se escribió antes, sin ese error). embedded-postgres (async-exit-hook)
// pisaba ese código con process.exit(0): tests/pg.ts ya lo neutraliza, y este envoltorio no depende de eso. Éxito = TODO esto:
//   · el envoltorio NO recibió SIGINT/SIGTERM/SIGHUP (una ejecución interrumpida falla aunque el hijo limpie y salga con 0);
//   · el proceso se inició, terminó SIN señal y con código de salida exactamente 0 (proceso y salidas ya cerrados);
//   · el reporte JSON existe, es válido, success=true, 0 fallos y al menos 1 prueba;
//   · la salida no contiene «error during close» (falló un cierre) ni «close timed out after …ms» (el cierre se atascó y
//     Vitest forzó la salida con process.exit(): con un reporte verde sale con 0). Son las únicas inspecciones de texto:
//     específicas, no cualquier advertencia. stdout y stderr se analizan con búferes independientes (scripts/close-scan.mjs).
// Uso: node scripts/run-vitest.mjs [opciones de vitest]. VB_VITEST_BIN solo se usa en las pruebas del propio envoltorio.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStreamScanner } from "./close-scan.mjs";

const bin = process.env.VB_VITEST_BIN ?? "node_modules/.bin/vitest";
const dir = mkdtempSync(join(tmpdir(), "vb-vitest-"));
const out = join(dir, "resultado.json");

const problems = [];
let closeError = false;
let closeStuck = false;
const onFlag = (kind) => { if (kind === "closeError") closeError = true; else closeStuck = true; };
// UN escáner por flujo: nunca se mezclan los restos sin salto de línea de stdout con lo que llega por stderr.
const scanOut = createStreamScanner(onFlag);
const scanErr = createStreamScanner(onFlag);

const child = spawn(bin, ["run", ...process.argv.slice(2), "--reporter=default", "--reporter=json", `--outputFile.json=${out}`], { stdio: ["inherit", "pipe", "pipe"] });
child.stdout.on("data", (d) => { process.stdout.write(d); scanOut.push(d); });
child.stderr.on("data", (d) => { process.stderr.write(d); scanErr.push(d); });
child.stdout.on("end", () => scanOut.end());
child.stderr.on("end", () => scanErr.end());
// Ctrl-C / SIGTERM / SIGHUP: se propagan al hijo para que limpie PostgreSQL, pero el envoltorio RECUERDA que fue interrumpido:
// aunque el hijo logre limpiar y termine con 0 y con el reporte verde, una ejecución interrumpida NO es un éxito.
let interrupted = null;
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { interrupted ??= sig; child.kill(sig); });

// 'close' (no 'exit'): ocurre cuando el proceso terminó Y sus salidas se cerraron, así ya vimos todo lo que imprimió.
const result = await new Promise((resolve) => {
  child.once("error", (e) => resolve({ spawnError: e }));
  child.once("close", (code, signal) => resolve({ code, signal }));
});

scanOut.end(); scanErr.end(); // por si algún flujo no emitió "end" (idempotente: el resto ya se consumió)
if (interrupted) problems.push(`la ejecución fue interrumpida por la señal ${interrupted} (aunque el hijo terminó con ${result.signal ?? result.code ?? "?"})`);
if (result.spawnError) problems.push(`no se pudo iniciar vitest (${result.spawnError.code ?? result.spawnError.message})`);
else {
  if (result.signal) problems.push(`vitest terminó por la señal ${result.signal}`);
  else if (result.code === null || result.code === undefined) problems.push("vitest terminó sin código de salida");
  else if (result.code !== 0) problems.push(`vitest terminó con código ${result.code}`);
}
try {
  const j = JSON.parse(readFileSync(out, "utf8"));
  if (j.success !== true || j.numFailedTests !== 0 || j.numFailedTestSuites !== 0) problems.push("el reporte indica pruebas fallidas");
  if (!(j.numTotalTests > 0)) problems.push("el reporte no contiene pruebas");
} catch { problems.push("el reporte JSON falta o no es válido"); }
if (closeError) problems.push("error durante el cierre (globalTeardown/pool): «error during close»");
if (closeStuck) problems.push("el cierre se atascó y Vitest forzó la salida: «close timed out after …ms»");
rmSync(dir, { recursive: true, force: true });

if (problems.length) {
  console.error(`\n✗ Las pruebas NO terminaron correctamente:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
