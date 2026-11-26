import { describe, expect, it } from "vitest";
import { jobsDue } from "@/lib/job-schedule";

const at = (h: number, m: number) => new Date(Date.UTC(2026, 9, 6, h, m, 5));

describe("calendario de tareas (UTC, planificador cada 10 min)", () => {
  it("el correo corre en cada ejecución", () => {
    for (const m of [0, 10, 20, 30, 40, 50]) expect(jobsDue(at(9, m))).toContain("mail");
  });
  it("conciliación cada 30 min, archivos cada hora, mantenimiento y avisos una vez al día", () => {
    expect(jobsDue(at(9, 0))).toEqual(["mail", "reconcile", "uploads"]);
    expect(jobsDue(at(9, 10))).toEqual(["mail"]);
    expect(jobsDue(at(9, 30))).toEqual(["mail", "reconcile"]);
    expect(jobsDue(at(3, 0))).toEqual(["mail", "reconcile", "uploads", "housekeeping"]);
    expect(jobsDue(at(15, 0))).toEqual(["mail", "reconcile", "uploads", "notices"]);
  });
  it("un retraso de unos minutos dentro de la ventana no cambia qué toca", () => {
    expect(jobsDue(at(3, 7))).toEqual(jobsDue(at(3, 0)));
    expect(jobsDue(at(15, 9))).toEqual(jobsDue(at(15, 0)));
  });
  it("en un día hay exactamente 1 mantenimiento, 1 aviso, 24 de archivos, 48 de conciliación y 144 de correo; nunca purge", () => {
    const count: Record<string, number> = {};
    for (let h = 0; h < 24; h++) for (const m of [0, 10, 20, 30, 40, 50]) for (const j of jobsDue(at(h, m))) count[j] = (count[j] ?? 0) + 1;
    expect(count).toEqual({ mail: 144, reconcile: 48, uploads: 24, housekeeping: 1, notices: 1 });
  });
});
