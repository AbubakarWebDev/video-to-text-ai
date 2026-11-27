import type { NextRequest } from "next/server";
import { addMaterial, listMaterials, MAX_MATERIAL_BYTES } from "@/lib/materials";
import { fail, json, loadJob, rejectCrossSite } from "@/lib/http";

export async function GET(_req: Request, ctx: RouteContext<"/api/jobs/[id]/materials">) {
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  return json(await listMaterials(job.id));
}

/** Upload one file as the raw request body: POST /api/jobs/<id>/materials?name=<file name>. */
export async function POST(req: NextRequest, ctx: RouteContext<"/api/jobs/[id]/materials">) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  const name = req.nextUrl.searchParams.get("name") ?? "";
  const size = Number(req.headers.get("content-length") ?? "0");
  if (!name) return fail("Missing file name.");
  if (size > MAX_MATERIAL_BYTES) return fail("Files can be at most 50 MB.", 413);
  if (!req.body) return fail("No file received.");
  try {
    return json(await addMaterial(job.id, name, req.body, size), 201);
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}
