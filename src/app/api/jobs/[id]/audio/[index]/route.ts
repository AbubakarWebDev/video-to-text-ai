import path from "node:path";
import { chunkAudioName, jobPaths } from "@/lib/paths";
import { serveFile } from "@/lib/serve-file";
import { fail, loadJob } from "@/lib/http";

/** Serves one 32 kbps MP3 chunk with HTTP Range support, so the player can seek. */
export async function GET(req: Request, ctx: RouteContext<"/api/jobs/[id]/audio/[index]">) {
  const { id, index } = await ctx.params;
  const job = await loadJob(Promise.resolve({ id }));
  if (job instanceof Response) return job;
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= job.chunks.length) return fail("No such chunk.", 404);
  return serveFile(req, path.join(jobPaths(job.id).chunksDir, chunkAudioName(i)), "audio/mpeg");
}
