import { createPiece, getPieceDetail, publishDraft } from "@/server/pieces";
import { createProject } from "@/server/projects";
import { createReviewLink, openLink, reviewerContext, setReviewerName, type RCtx } from "@/server/review";
import { makeOwner } from "./helpers";

// Propietario + proyecto + pieza publicada + enlace + sesión de revisor con nombre.
export async function reviewFixture(name = "Ana", piece0: { title: string; body: string } = { title: "Pieza", body: "Texto" }) {
  const o = await makeOwner("revision");
  const project = await createProject(o.ws, "Cliente");
  const piece = await createPiece(o.ws, project, { title: piece0.title, body: piece0.body, alt: "" });
  await publishDraft(o.ws.id, piece);
  const link = await createReviewLink(o.ws, project);
  const v1 = (await getPieceDetail(o.ws.id, piece)).piece.published_version_id!;
  return { ...o, project, piece, link, v1, ctx: await reviewerSession(link.token, name) };
}
export async function reviewerSession(token: string, name?: string): Promise<RCtx> {
  const s = (await openLink(token))!;
  let ctx = (await reviewerContext(s.secret))!;
  if (name) { await setReviewerName(ctx, name); ctx = (await reviewerContext(s.secret))!; }
  return ctx;
}
