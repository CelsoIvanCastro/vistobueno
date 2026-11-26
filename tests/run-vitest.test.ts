import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Pruebas del envoltorio scripts/run-vitest.mjs (puerta de las pruebas). Los casos "rojos" son CONTROLES deliberados: se
// ejecutan en un proyecto de Vitest aislado (tests/wrapper-fixtures) y aquí solo se verifica el código de salida del envoltorio.
const root = path.resolve(import.meta.dirname, "..");
const FIX = path.join(root, "tests/wrapper-fixtures");

// entorno limpio: el Vitest interno no debe creerse un worker del externo
const cleanEnv = (extra: Record<string, string>) =>
  ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITEST|VB_|NODE_OPTIONS)/.test(k))), ...extra }) as unknown as NodeJS.ProcessEnv;

function run(env: Record<string, string>, args: string[] = []) {
  const r = spawnSync(process.execPath, ["scripts/run-vitest.mjs", ...args], { cwd: root, env: cleanEnv(env), encoding: "utf8", timeout: 180_000 });
  return { status: r.status, signal: r.signal, out: `${r.stdout}\n${r.stderr}` };
}
const real = (wrapperCase: string) => run({ VB_WRAPPER_CASE: wrapperCase }, ["--config", path.join(FIX, "vitest.config.mjs")]);
const fake = (mode: string, extra: Record<string, string> = {}) => run({ VB_VITEST_BIN: path.join(FIX, "fake-vitest.mjs"), VB_FAKE: mode, ...extra });

describe("G05 · el envoltorio solo da éxito si terminan bien las pruebas Y la finalización (Vitest real, proyecto aislado)", () => {
  it("prueba verde con cierre correcto (PostgreSQL real) → 0", () => {
    const r = real("green_pg");
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toMatch(/NO terminaron correctamente/);
  });

  it("aserción roja → no cero", () => {
    const r = real("red");
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/el reporte indica pruebas fallidas/);
  });

  it("prueba verde + globalTeardown que primero limpia PostgreSQL y DESPUÉS lanza error → no cero (el caso de la revisión)", () => {
    const r = real("teardown_after_pg");
    expect(r.out).toMatch(/error during close/);
    expect(r.out).toMatch(/Tests\s+1 passed/); // las pruebas SÍ pasaron: lo que falla es la finalización
    expect(r.status).not.toBe(0);
  });

  it("error de cierre con el código de salida ENMASCARADO (process.exit(0) en beforeExit) → no cero: el envoltorio no depende del código", () => {
    const r = real("teardown_masked");
    expect(r.out).toMatch(/error during close/);
    expect(r.out).toMatch(/Tests\s+1 passed/);
    expect(r.out).toMatch(/error durante el cierre/); // detectado por la línea específica, no por el código
    expect(r.status).not.toBe(0);
  });

  it("cierre ATASCADO: Vitest imprime «close timed out», fuerza la salida con un reporte verde y el código podría ser 0 → el envoltorio falla", () => {
    const r = real("teardown_hang");
    expect(r.out).toMatch(/close timed out after \d+ms/);
    expect(r.out).toMatch(/Tests\s+1 passed/); // las pruebas pasaron: lo que falla es la finalización
    expect(r.out).toMatch(/el cierre se atascó/);
    expect(r.status).not.toBe(0);
  });

  it("H03 · progreso en STDOUT sin salto de línea + aviso «close timed out» por STDERR (Vitest real, cierre atascado) → no cero", () => {
    const r = real("teardown_hang_mixed");
    expect(r.out).toMatch(/progreso sin salto de línea/); // el progreso sí se emitió por stdout, sin salto
    expect(r.out).toMatch(/close timed out after \d+ms/); // y Vitest avisó del atasco por stderr
    expect(r.out).toMatch(/Tests\s+1 passed/); // con un reporte verde
    expect(r.out).toMatch(/el cierre se atascó/);
    expect(r.status).not.toBe(0);
  });

  it("H03 · progreso en STDOUT sin salto + «error during close» por STDERR con el código de salida enmascarado → no cero (exige búferes independientes)", () => {
    const r = real("teardown_error_mixed");
    expect(r.out).toMatch(/progreso sin salto de línea/);
    expect(r.out).toMatch(/error during close/);
    expect(r.out).toMatch(/Tests\s+1 passed/);
    expect(r.out).toMatch(/error durante el cierre/);
    expect(r.status).not.toBe(0);
  });

  it.each(["SIGTERM", "SIGINT"] as const)("J04 · interrupción (%s) DESPUÉS del reporte: el hijo limpia y termina con 0 con el reporte verde, pero el envoltorio falla", async (sig) => {
    const child = spawn(process.execPath, ["scripts/run-vitest.mjs", "--config", path.join(FIX, "vitest.config.mjs")], {
      cwd: root, env: cleanEnv({ VB_WRAPPER_CASE: "signal_after_report" }), stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res) => child.once("close", (code, signal) => res({ code, signal })));
    const t0 = Date.now();
    while (!/TEARDOWN_INICIADO/.test(out)) { // el reporte ya se escribió: las pruebas terminaron y empezó el cierre
      if (Date.now() - t0 > 60_000) { child.kill("SIGKILL"); throw new Error(`el cierre no empezó:\n${out}`); }
      await new Promise((r) => setTimeout(r, 25));
    }
    child.kill(sig); // interrupción del envoltorio (CI cancelando el trabajo, Ctrl-C...)
    const { code, signal } = await Promise.race([exited, new Promise<never>((_, rej) => setTimeout(() => { child.kill("SIGKILL"); rej(new Error(`el envoltorio no terminó:\n${out}`)); }, 60_000))]);
    expect(out).toMatch(/Tests\s+1 passed/); // las pruebas pasaron y el reporte es verde
    expect(out).not.toMatch(/close timed out|error during close/); // el cierre NO falló por otra causa: solo hubo interrupción
    expect(out).toMatch(new RegExp(`interrumpida por la señal ${sig}`));
    expect(signal).toBeNull(); // el envoltorio terminó por sí mismo (limpió), no muerto por la señal
    expect(code).not.toBe(0);
  });

  it("terminación anómala (el proceso principal de Vitest muere por SIGKILL) → no cero", () => {
    const r = real("killed");
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/señal SIGKILL|sin código de salida|reporte JSON falta/);
  });
});

describe("G05 · capa 1: SIN el envoltorio, Vitest ya sale con código distinto de cero (el exitCode no se pierde)", () => {
  const direct = (wrapperCase: string) => {
    const r = spawnSync("node_modules/.bin/vitest", ["run", "--config", path.join(FIX, "vitest.config.mjs")], { cwd: root, env: cleanEnv({ VB_WRAPPER_CASE: wrapperCase }), encoding: "utf8", timeout: 180_000 });
    return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
  };
  it("aserción roja (con embedded-postgres importado, su hook de salida activo) → 1", () => {
    expect(direct("red").status).toBe(1);
  });
  it("error de globalTeardown DESPUÉS de limpiar PostgreSQL (hook de embedded-postgres activo) → 1, sin el TypeError del hook", () => {
    const r = direct("teardown_after_pg");
    expect(r.out).toMatch(/error during close/);
    expect(r.out).not.toMatch(/done is not a function/);
    expect(r.status).toBe(1);
  });
  it("cierre correcto con PostgreSQL real → 0 y sin ruido del hook", () => {
    const r = direct("green_pg");
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toMatch(/done is not a function|TypeError/);
  });
});

describe("G05 · decisión del envoltorio ante reportes y códigos anómalos (Vitest falso)", () => {
  it("control positivo: reporte válido y salida 0 → 0", () => {
    const r = fake("ok");
    expect(r.status, r.out).toBe(0);
  });
  it("una advertencia o una frase que solo MENCIONA «error during close» no es un fallo (sin falsos positivos)", () => {
    const r = fake("harmless_text");
    expect(r.status, r.out).toBe(0);
  });
  it.each([
    ["no_report", /reporte JSON falta o no es válido/],
    ["bad_json", /reporte JSON falta o no es válido/],
    ["failed_report", /pruebas fallidas/],
    ["no_tests", /no contiene pruebas/],
    ["exit_code", /código 3/],
    ["close_text", /error durante el cierre/],
    ["close_text_stdout", /error durante el cierre/],
    ["close_timeout", /el cierre se atascó/],
    ["signal", /señal SIGTERM/],
  ])("%s → no cero y dice por qué", (mode, why) => {
    const r = fake(mode);
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(why);
  });
  it("error al iniciar el proceso (binario inexistente) → no cero", () => {
    const r = run({ VB_VITEST_BIN: path.join(FIX, "no-existe") });
    expect(r.status).not.toBe(0);
    expect(r.out).toMatch(/no se pudo iniciar vitest/);
  });
});

// ── Escáner de diagnósticos de cierre (H03): pruebas pequeñas del parser ─────────────────────────────────────────────────
type Scanner = { push(c: Buffer | string): void; end(): void };
// @ts-expect-error -- módulo .mjs sin declaraciones de tipos (allowJs desactivado)
const { createStreamScanner } = (await import("../scripts/close-scan.mjs")) as unknown as { createStreamScanner(f: (k: string) => void, l?: (line: string) => void): Scanner };
const scanner = () => { const flags: string[] = []; const lines: string[] = []; return { flags, lines, s: createStreamScanner((k) => flags.push(k), (l) => lines.push(l)) }; };

describe("H03 · escáner de cierre: un búfer por flujo, fragmentos, multibyte y resto final", () => {
  it("el aviso completo en una línea se detecta; cualquier otra advertencia o texto de progreso no", () => {
    const { flags, s } = scanner();
    s.push("Warning: algo inofensivo\nprogreso 50%\nclose timed out after 500ms\n");
    s.end();
    expect(flags).toEqual(["closeStuck"]);
    const n = scanner();
    n.s.push("Warning: algo\nel mensaje 'close timed out after 5ms' dentro de una frase continúa aquí\nuna mención de error during close en medio de la línea no cuenta\n");
    n.s.end();
    expect(n.flags).toEqual([]);
  });

  it("aviso DIVIDIDO entre fragmentos (incluso en medio de la frase y del número) se reconstruye", () => {
    const { flags, s } = scanner();
    for (const part of ["clo", "se timed ou", "t after 5", "00ms", "\n"]) s.push(part);
    s.end();
    expect(flags).toEqual(["closeStuck"]);
    const e = scanner();
    for (const part of ["erro", "r during cl", "ose Error: boom\n"]) e.s.push(part);
    e.s.end();
    expect(e.flags).toEqual(["closeError"]);
  });

  it("resto FINAL sin salto de línea: se consume en end()", () => {
    const { flags, s } = scanner();
    s.push("close timed out after 1500ms");
    expect(flags).toEqual([]); // aún no hay línea completa
    s.end();
    expect(flags).toEqual(["closeStuck"]);
  });

  it("caracteres multibyte partidos entre fragmentos no corrompen el texto ni el diagnóstico", () => {
    const { flags, lines, s } = scanner();
    const bytes = Buffer.from("cierre ñandú ✓\nerror during close Error: señal ✓\nclose timed out after 9ms\n", "utf8");
    for (let i = 0; i < bytes.length; i += 3) s.push(bytes.subarray(i, i + 3)); // fragmentos de 3 bytes: parten ñ, ú y ✓
    s.end();
    expect(flags).toEqual(["closeError", "closeStuck"]);
    expect(lines).toEqual(["cierre ñandú ✓", "error during close Error: señal ✓", "close timed out after 9ms"]); // sin U+FFFD
  });

  it("stdout y stderr con búferes INDEPENDIENTES: el resto sin salto de uno no se antepone al aviso del otro", () => {
    const out = scanner();
    const err = scanner();
    out.s.push("cerrando recursos... progreso sin salto de línea"); // stdout: queda un resto sin terminar
    err.s.push("close timed out after 500ms\n"); // stderr: el aviso llega después
    out.s.end(); err.s.end();
    expect(err.flags).toEqual(["closeStuck"]); // con un acumulador único esto NO coincidía
    expect(out.flags).toEqual([]);
    // y al revés, con el orden de llegada invertido
    const e2 = scanner(); const o2 = scanner();
    e2.s.push("close timed out after 500ms\n"); o2.s.push("progreso sin salto"); e2.s.end(); o2.s.end();
    expect(e2.flags).toEqual(["closeStuck"]);
  });

  it("progreso sin salto de línea ANTERIOR en el mismo flujo, códigos ANSI y fin de línea CRLF", () => {
    const a = scanner();
    a.s.push("progreso sin salto");
    a.s.push("close timed out after 500ms\n");
    a.s.end();
    expect(a.flags).toEqual(["closeStuck"]);
    const b = scanner();
    b.s.push("\u001b[33mclose timed out after 500ms\u001b[39m\r\n\u001b[31merror during close\u001b[39m Error: x\r\n");
    b.s.end();
    expect(b.flags).toEqual(["closeStuck", "closeError"]);
  });
});

