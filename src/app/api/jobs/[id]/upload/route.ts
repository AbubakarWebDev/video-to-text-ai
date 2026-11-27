import fs from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebStream } from "node:stream/web";
import { jobPaths } from "@/lib/paths";
import { log, updateJob } from "@/lib/jobs";
import { runtime } from "@/lib/runtime";
import { enqueue } from "@/lib/worker";
import { removeQuietly } from "@/lib/fsutil";
import { fileExtension } from "@/lib/validate";
import { fail, json, loadJob, rejectCrossSite } from "@/lib/http";

/**
 * Receives the raw file as the request body and streams it straight to disk.
 * Nothing is buffered in memory, so multi-GB files are fine.
 */
export async function PUT(req: Request, ctx: RouteContext<"/api/jobs/[id]/upload">) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  if (job.source.kind !== "upload" || job.status !== "uploading") return fail("This job isn't waiting for a file.", 409);
  const r = runtime();
  if (r.uploads.has(job.id)) return fail("An upload for this job is already in progress.", 409);
  if (!req.body) return fail("No file received.");

  const expected = job.source.size;
  const p = jobPaths(job.id);
  const dest = path.join(p.dir, `source.${fileExtension(job.source.fileName)}`);
  const part = `${dest}.part`;
  let received = 0;
  let nextLog = 0.25;

  r.uploads.add(job.id);
  log(job.id, "info", `Receiving ${job.source.fileName} (${(expected / 1024 ** 2).toFixed(1)} MB)…`);
  try {
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length;
        if (received > expected) return cb(new Error("The file is bigger than announced."));
        if (received / expected >= nextLog) {
          log(job.id, "info", `Uploaded ${Math.round((received / expected) * 100)}%`);
          nextLog += 0.25;
        }
        cb(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(req.body as unknown as NodeWebStream<Uint8Array>),
      counter,
      fs.createWriteStream(part),
    );
    if (received !== expected) {
      throw new Error(`Upload incomplete (${received.toLocaleString()} of ${expected.toLocaleString()} bytes).`);
    }
    await fs.promises.rename(part, dest);
    await updateJob(job.id, (j) => {
      j.steps.download = "done";
    });
    log(job.id, "info", "Upload complete.");
    r.uploads.delete(job.id);
    await enqueue(job.id);
    return json({ ok: true });
  } catch (err) {
    r.uploads.delete(job.id);
    await removeQuietly(part);
    const msg = `Upload failed: ${err instanceof Error ? err.message : String(err)}`;
    await updateJob(job.id, (j) => {
      j.status = "error";
      j.error = `${msg} Delete this job and try again.`;
    }).catch(() => undefined);
    log(job.id, "error", msg);
    return fail(msg, 400);
  }
}
