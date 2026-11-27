import fs from "node:fs/promises";
import type { NextRequest } from "next/server";
import { jobPaths } from "@/lib/paths";
import { fail, loadJob } from "@/lib/http";

const FILES = {
  "transcript.md": "transcript",
  "transcript.en.md": "transcriptEn",
  "summary.md": "summary",
} as const;

function downloadName(title: string, name: string): string {
  const base = title.replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "video";
  return `${base} - ${name}`;
}

export async function GET(req: NextRequest, ctx: RouteContext<"/api/jobs/[id]/files/[name]">) {
  const { id, name } = await ctx.params;
  const job = await loadJob(Promise.resolve({ id }));
  if (job instanceof Response) return job;
  if (!(name in FILES)) return fail("Unknown file.", 404);
  const key = FILES[name as keyof typeof FILES];
  let text: string;
  try {
    text = await fs.readFile(jobPaths(job.id)[key], "utf8");
  } catch {
    return fail("This file isn't ready yet.", 404);
  }
  const headers: Record<string, string> = {
    "Content-Type": "text/markdown; charset=utf-8",
    "Cache-Control": "no-store",
  };
  if (req.nextUrl.searchParams.get("download") === "1") {
    const fname = downloadName(job.title, name);
    const ascii = fname.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
    headers["Content-Disposition"] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fname)}`;
  }
  return new Response(text, { headers });
}
