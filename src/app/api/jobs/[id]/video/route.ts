import type { NextRequest } from "next/server";
import { jobPaths } from "@/lib/paths";
import { findFinishedFile } from "@/lib/download";
import { serveFile } from "@/lib/serve-file";
import { fail, loadJob } from "@/lib/http";

/** The optional full video (video.mp4): streamed for the player, or as a download with ?download=1. */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/jobs/[id]/video">) {
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  const file = await findFinishedFile(jobPaths(job.id).dir, "video");
  if (!file || !job.outputs.video) return fail("The full video isn't available for this job.", 404);
  const extra: Record<string, string> = {};
  if (req.nextUrl.searchParams.get("download") === "1") {
    const base = job.title.replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "video";
    const name = `${base}.mp4`;
    const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
    extra["Content-Disposition"] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  }
  return serveFile(req, file, "video/mp4", extra);
}
