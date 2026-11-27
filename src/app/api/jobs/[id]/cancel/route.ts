import { cancel } from "@/lib/worker";
import { fail, json, loadJob, rejectCrossSite } from "@/lib/http";

export async function POST(req: Request, ctx: RouteContext<"/api/jobs/[id]/cancel">) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  if (!(await cancel(job.id))) return fail("This job isn't running.", 409);
  return json({ ok: true });
}
