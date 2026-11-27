import { subscribe } from "@/lib/events";
import { getJob, readLogs } from "@/lib/jobs";
import { loadJob } from "@/lib/http";
import type { JobStreamEvent } from "@/lib/types";

/** Server-Sent Events: an initial snapshot, then every job/log update as it happens. */
export async function GET(req: Request, ctx: RouteContext<"/api/jobs/[id]/events">) {
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  const id = job.id;
  const enc = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const write = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(text));
        } catch {
          cleanup();
        }
      };
      const send = (e: JobStreamEvent) => write(`data: ${JSON.stringify(e)}\n\n`);
      const unsubscribe = subscribe(id, send);
      const heartbeat = setInterval(() => write(": ping\n\n"), 15_000);
      cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      req.signal.addEventListener("abort", () => cleanup(), { once: true });

      write("retry: 3000\n\n");
      const fresh = await getJob(id);
      if (fresh) send({ type: "init", job: fresh, logs: await readLogs(id) });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
