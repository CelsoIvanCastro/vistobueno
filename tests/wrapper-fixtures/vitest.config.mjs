// Proyecto de Vitest AISLADO para probar scripts/run-vitest.mjs. No forma parte de `npm test` (su include es propio):
// los casos "rojos" son controles deliberados, contenidos por tests/run-vitest.test.ts.
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const config = {
  root,
  resolve: { alias: { "@": path.resolve(root, "../../src") } },
  test: { include: ["case.test.mjs"], globalSetup: ["./setup.ts"], environment: "node", testTimeout: 30_000, hookTimeout: 90_000, teardownTimeout: 1_500 },
};
export default config;
