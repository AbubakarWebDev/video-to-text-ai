import { removeMaterial } from "@/lib/materials";
import { fail, json, loadJob, rejectCrossSite } from "@/lib/http";

export async function DELETE(req: Request, ctx: RouteContext<"/api/jobs/[id]/materials/[mid]">) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const { id, mid } = await ctx.params;
  const job = await loadJob(Promise.resolve({ id }));
  if (job instanceof Response) return job;
  if (!/^[a-f0-9]{12}$/.test(mid) || !(await removeMaterial(job.id, mid))) return fail("No such file.", 404);
  return json({ ok: true });
}
