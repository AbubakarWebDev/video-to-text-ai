import { cleanTitle, deleteChat, getChat, isValidChatId, renameChat } from "@/lib/chats";
import { fail, json, loadJob, readJsonBody, rejectCrossSite } from "@/lib/http";
import type { Job } from "@/lib/types";

type Ctx = RouteContext<"/api/jobs/[id]/chats/[chatId]">;

async function resolve(ctx: Ctx): Promise<{ job: Job; chatId: string } | Response> {
  const { id, chatId } = await ctx.params;
  const job = await loadJob(Promise.resolve({ id }));
  if (job instanceof Response) return job;
  if (!isValidChatId(chatId)) return fail("No such chat.", 404);
  return { job, chatId };
}

/** One conversation with all its messages. */
export async function GET(_req: Request, ctx: Ctx) {
  const r = await resolve(ctx);
  if (r instanceof Response) return r;
  const chat = await getChat(r.job.id, r.chatId);
  return chat ? json(chat) : fail("No such chat.", 404);
}

/** Rename: { title }. */
export async function PATCH(req: Request, ctx: Ctx) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const r = await resolve(ctx);
  if (r instanceof Response) return r;
  const body = await readJsonBody<{ title?: unknown }>(req, 4096);
  const title = cleanTitle(body?.title);
  if (!title) return fail("Give the chat a name (up to 120 characters).");
  const chat = await renameChat(r.job.id, r.chatId, title);
  return chat ? json(chat) : fail("No such chat.", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const r = await resolve(ctx);
  if (r instanceof Response) return r;
  return (await deleteChat(r.job.id, r.chatId)) ? json({ ok: true }) : fail("No such chat.", 404);
}
