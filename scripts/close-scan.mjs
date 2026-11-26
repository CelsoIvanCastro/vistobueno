// Escáner de diagnósticos de CIERRE de Vitest sobre un flujo de salida (stdout o stderr), con su PROPIO búfer y decodificador:
// stdout y stderr NO se mezclan (si stdout termina sin salto de línea, su resto no puede anteponerse al aviso de stderr),
// los diagnósticos fragmentados entre fragmentos se reconstruyen dentro de cada flujo, los caracteres multibyte partidos
// entre fragmentos se respetan (StringDecoder) y el resto final sin salto de línea se consume en end().
//
// Diagnósticos reales de Vitest 5.0.3 (vitest/dist/chunks/index.*.js):
//   · «error during close <error>»        → falló un globalTeardown o el cierre del pool (logger.error).
//   · «close timed out after <n>ms»        → el cierre terminó pero algo mantiene vivo el proceso; Vitest fuerza process.exit()
//                                            (console.warn; con un reporte verde el código puede ser 0).
// Son específicos: ni cualquier advertencia ni texto de progreso cuentan como fallo.
import { StringDecoder } from "node:string_decoder";

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
// «error during close» al INICIO de la línea (Vitest lo imprime con su registro de errores); «close timed out after Nms» como
// FINAL de línea, aunque lo preceda un progreso sin salto de línea del MISMO flujo pegado sin separador (si la frase continúa
// con más texto, es una mención dentro de una oración y no cuenta).
export const DIAGNOSTICS = {
  closeError: /^\s*error during close\b/,
  closeStuck: /close timed out after \d+ms\s*$/,
};

/**
 * @param {(kind: "closeError" | "closeStuck") => void} onFlag
 * @param {(line: string) => void} [onLine] recibe cada línea reconstruida (sin ANSI ni CR); lo usan las pruebas del escáner
 */
export function createStreamScanner(onFlag, onLine) {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  const scan = (lines) => {
    for (const raw of lines) {
      const line = raw.replace(ANSI, "").replace(/\r$/, "");
      onLine?.(line);
      for (const [kind, re] of Object.entries(DIAGNOSTICS)) if (re.test(line)) onFlag(kind);
    }
  };
  return {
    /** @param {Buffer | string} chunk */
    push(chunk) {
      const lines = (rest + (typeof chunk === "string" ? chunk : decoder.write(chunk))).split("\n");
      rest = lines.pop() ?? "";
      scan(lines);
    },
    end() {
      const tail = rest + decoder.end();
      rest = "";
      if (tail) scan(tail.split("\n"));
    },
  };
}
