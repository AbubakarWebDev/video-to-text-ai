import "server-only";
import { getJob } from "./jobs";
import type { Job } from "./types";

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function fail(message: string, status = 400): Response {
  return json({ error: message }, status);
}

/**
 * Block cross-site requests to state-changing endpoints. The app listens on localhost,
 * but any website you visit could otherwise POST to it from your browser.
 */
export function rejectCrossSite(req: Request): Response | null {
  if (req.headers.get("sec-fetch-site") === "cross-site") return fail("Cross-site request blocked.", 403);
  const origin = req.headers.get("origin");
  if (!origin) return null;
  try {
    if (new URL(origin).host !== req.headers.get("host")) return fail("Cross-origin request blocked.", 403);
  } catch {
    return fail("Bad origin.", 403);
  }
  return null;
}

/** Read a small JSON body with a size cap (never used for video uploads). */
export async function readJsonBody<T>(req: Request, maxBytes = 2 * 1024 * 1024): Promise<T | null> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > maxBytes) return null;
  try {
    const text = await req.text();
    if (text.length > maxBytes) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export async function loadJob(params: Promise<{ id: string }>): Promise<Job | Response> {
  const { id } = await params;
  const job = await getJob(id);
  return job ?? fail("Job not found.", 404);
}
