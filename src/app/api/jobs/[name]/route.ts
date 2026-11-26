import { timingSafeEqual } from "node:crypto";
import { env } from "@/server/env";
import { json } from "@/server/http";
import { JOBS } from "@/server/jobs";
import { cidOf, clientIp, logSecurity } from "@/server/security";

// Tareas de mantenimiento: solo con "Authorization: Bearer <CRON_SECRET>". Si CRON_SECRET no está configurado, no existen.
async function run(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const secret = env().CRON_SECRET;
  if (!secret) return json({ ok: false, error: "not_found" }, 404);
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (got.length !== want.length || !timingSafeEqual(got, want)) {
    await logSecurity("job_denied", { ip: clientIp(req.headers), correlationId: cidOf(req.headers) });
    return json({ ok: false, error: "unauthorized" }, 401);
  }
  const { name } = await params;
  const job = Object.hasOwn(JOBS, name) ? JOBS[name] : undefined;
  if (!job) return json({ ok: false, error: "not_found" }, 404);
  return json({ ok: true, result: await job() });
}
export const GET = run;
export const POST = run;
