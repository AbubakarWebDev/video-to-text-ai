import { enqueue } from "@/lib/worker";
import { isActive } from "@/lib/runtime";
import { log } from "@/lib/jobs";
import { fail, json, loadJob, rejectCrossSite } from "@/lib/http";

export async function POST(req: Request, ctx: RouteContext<"/api/jobs/[id]/resume">) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  if (isActive(job.id)) return fail("This job is already running.", 409);
  if (job.status === "uploading") return fail("The upload hasn't finished.", 409);
  log(job.id, "info", "Resuming — finished steps and chunks are reused.");
  await enqueue(job.id);
  return json({ ok: true });
}
