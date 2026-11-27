import { listChats } from "@/lib/chats";
import { json, loadJob } from "@/lib/http";

/** Saved conversations for this video, most recent first. */
export async function GET(_req: Request, ctx: RouteContext<"/api/jobs/[id]/chats">) {
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  return json(await listChats(job.id));
}
