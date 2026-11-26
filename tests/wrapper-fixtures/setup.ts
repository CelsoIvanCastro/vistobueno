import { startPg } from "../pg";

// Cierres controlados según VB_WRAPPER_CASE (solo para tests/run-vitest.test.ts).
export default async function setup() {
  process.env.VB_MAIN_PID = String(process.pid); // el proceso principal de Vitest (los workers heredan el entorno)
  const c = process.env.VB_WRAPPER_CASE;
  if (c === "green_pg") {
    const pg = await startPg();
    return async () => { await pg.stop(); };
  }
  if (c === "teardown_after_pg") {
    // PostgreSQL REAL arrancado y limpiado correctamente; el error llega DESPUÉS de limpiar (el caso de la revisión).
    const pg = await startPg();
    return async () => { await pg.stop(); throw new Error("fallo del cierre DESPUÉS de limpiar PostgreSQL"); };
  }
  if (c === "teardown_hang") {
    // El cierre termina pero algo (un manejador abierto) mantiene vivo el proceso: tras `teardownTimeout` Vitest imprime
    // «close timed out after …ms» y fuerza la salida con process.exit() (con un reporte verde, código 0).
    setInterval(() => {}, 1_000);
    return async () => {};
  }
  if (c === "signal_after_report") {
    // J04: pruebas verdes y reporte ya escrito; el cierre queda vivo por un intervalo que SOLO se limpia al recibir SIGTERM/SIGINT:
    // el hijo limpia, termina con 0 y el reporte es verde. El wrapper, interrumpido, debe fallar igualmente.
    const handle = setInterval(() => {}, 1_000);
    const stop = () => clearInterval(handle);
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
    return async () => { process.stdout.write("TEARDOWN_INICIADO\n"); };
  }
  if (c === "teardown_hang_mixed") {
    // H03: progreso en STDOUT sin salto de línea y el cierre se atasca. El aviso «close timed out» llega después por STDERR:
    // un acumulador único antepondría el progreso al aviso y no coincidiría con la expresión regular.
    setInterval(() => {}, 1_000);
    return async () => { process.stdout.write("cerrando recursos... progreso sin salto de línea"); };
  }
  if (c === "teardown_error_mixed") {
    // H03: progreso en STDOUT sin salto de línea y un error de cierre cuyo aviso («error during close») sale por STDERR, con el
    // código de salida enmascarado: solo se detecta por el texto, y solo si stdout y stderr no comparten búfer.
    process.on("beforeExit", () => process.exit(0));
    return async () => { process.stdout.write("cerrando recursos... progreso sin salto de línea"); throw new Error("fallo del cierre tras escribir progreso"); };
  }
  if (c === "teardown_masked") {
    // Simula un hook de salida que fuerza el código 0 (lo que hacía embedded-postgres): el envoltorio no debe depender del código.
    process.on("beforeExit", () => process.exit(0));
    return async () => { throw new Error("fallo del cierre con el código de salida enmascarado"); };
  }
  return undefined;
}
