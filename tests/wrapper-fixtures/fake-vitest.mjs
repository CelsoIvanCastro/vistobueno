#!/usr/bin/env node
// "vitest" falso para probar cómo decide el envoltorio con reportes y códigos que el Vitest real casi no produce.
import { writeFileSync } from "node:fs";

const out = process.argv.find((a) => a.startsWith("--outputFile.json="))?.split("=").slice(1).join("=");
const ok = { success: true, numFailedTests: 0, numFailedTestSuites: 0, numTotalTests: 3 };
const write = (o) => writeFileSync(out, typeof o === "string" ? o : JSON.stringify(o));
switch (process.env.VB_FAKE) {
  case "ok": write(ok); break;
  case "no_report": break;
  case "bad_json": write("{no es json"); break;
  case "failed_report": write({ ...ok, success: false, numFailedTests: 1 }); break;
  case "no_tests": write({ ...ok, numTotalTests: 0 }); break;
  case "exit_code": write(ok); process.exit(3);
  case "close_text": write(ok); console.error("error during close Error: algo en el cierre"); break;
  case "close_text_stdout": write(ok); console.log("  error during close Error: por stdout"); break;
  case "close_timeout": write(ok); console.warn("close timed out after 10000ms"); console.warn("Tests closed successfully but something prevents the main process from exiting"); break;
  case "harmless_text": write(ok); console.error("Warning: algo inofensivo"); console.log("la frase 'error during close' dentro de otra línea no cuenta"); console.log("tampoco 'close timed out after 5ms' si no empieza la línea"); break;
  case "signal": write(ok); process.kill(process.pid, "SIGTERM"); await new Promise(() => {}); break;
}
