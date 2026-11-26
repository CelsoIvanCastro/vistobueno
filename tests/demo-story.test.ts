import { describe, expect, it } from "vitest";
import { LAST_PHASE, STORY, sceneState, type Phase } from "@/lib/demo-story";

// La demostración pública cuenta UNA historia (v1 → comentario → v2 → aprobación de la v2). La aprobación jamás debe verse
// ligada a la v1 ni a un título distinto del de la v2.
describe("historia de demostración", () => {
  const phases = [0, 1, 2, 3] as Phase[];

  it("la aprobación solo existe en la fase final y pertenece a la versión 2 con SU título", () => {
    for (const p of phases) {
      const s = sceneState(p);
      if (p !== LAST_PHASE) { expect(s.decision, `fase ${p}`).toBeNull(); expect(s.v2 === "approved", `fase ${p}`).toBe(false); }
    }
    const f = sceneState(LAST_PHASE);
    expect(f.decision).toEqual({ version: 2, title: STORY.versions[2].title, by: STORY.client });
    expect(f.v2).toBe("approved");
    expect(f.viewing).toBe(2);
    expect(STORY.versions[2].title).not.toBe(STORY.versions[1].title);
  });

  it("la versión 1 nunca queda aprobada: tras el comentario queda en «cambios solicitados» y se conserva en el historial", () => {
    for (const p of phases) expect(sceneState(p).v1).not.toBe("approved");
    expect(sceneState(0).v1).toBe("in_review");
    expect(sceneState(1).v1).toBe("changes_requested");
    expect(sceneState(1).commentOnV1).toBe(true);
    expect(sceneState(2).history).toEqual({ version: 1, by: STORY.client, text: "Ajusta el titular" });
    expect(sceneState(3).commentOnV1).toBe(false);
  });

  it("la versión mostrada cambia a la 2 solo cuando se publica y el comentario nuevo no aparece en la 2", () => {
    expect(phases.map((p) => sceneState(p).viewing)).toEqual([1, 1, 2, 2]);
    expect(phases.map((p) => sceneState(p).v2)).toEqual([null, null, "in_review", "approved"]);
  });
});
