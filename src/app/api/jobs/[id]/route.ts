import { deleteJobFiles, readLogs, renameJob } from "@/lib/jobs";
import { cancel, waitUntilStopped } from "@/lib/worker";
import { fail, json, loadJob, readJsonBody, rejectCrossSite } from "@/lib/http";
import { validateTitle } from "@/lib/validate";
import { runtime } from "@/lib/runtime";

export async function GET(_req: Request, ctx: RouteContext<"/api/jobs/[id]">) {
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  return json({ job, logs: await readLogs(job.id) });
}

/** Rename the job: { "title": "New name" }. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/jobs/[id]">) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  const body = await readJsonBody<{ title?: unknown }>(req, 8 * 1024);
  if (!body || typeof body !== "object" || !("title" in body)) return fail("Send a new title.");
  const title = validateTitle(body.title);
  if (!title.ok) return fail(title.error);
  if (!title.value) return fail("The title can't be empty.");
  return json({ job: await renameJob(job.id, title.value) });
}

export async function DELETE(req: Request, ctx: RouteContext<"/api/jobs/[id]">) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  if (runtime().uploads.has(job.id)) return fail("Cancel the upload first.", 409);
  await cancel(job.id);
  await waitUntilStopped(job.id);
  await deleteJobFiles(job.id);
  return json({ ok: true });
}
