import { expect, test } from "vitest";

test("caso del envoltorio", () => {
  const c = process.env.VB_WRAPPER_CASE;
  if (c === "red") expect(1).toBe(2); // aserción roja deliberada
  if (c === "killed") process.kill(Number(process.env.VB_MAIN_PID), "SIGKILL"); // terminación anómala del proceso principal de Vitest
  expect(true).toBe(true);
});
