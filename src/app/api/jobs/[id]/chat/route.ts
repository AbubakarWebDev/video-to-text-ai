import fs from "node:fs/promises";
import type { Content } from "@google/genai";
import { appendToChat, getChat, isValidChatId, newChatId, titleFromQuestion } from "@/lib/chats";
import { jobPaths } from "@/lib/paths";
import { readSettings } from "@/lib/settings";
import { createClient, modelChain, streamChat } from "@/lib/gemini";
import { chatSystemPrompt } from "@/lib/prompts";
import { buildMaterialParts } from "@/lib/materials";
import { transcriptBody } from "@/lib/transcript";
import { redact } from "@/lib/redact";
import { fail, loadJob, readJsonBody, rejectCrossSite } from "@/lib/http";
import type { ChatMessage, ChatStreamLine, ChatSummary } from "@/lib/types";

const MAX_QUESTION = 4000;
const HISTORY_TURNS = 20;

/**
 * Ask a question in a saved chat (`chatId`), or start a new chat (no `chatId`).
 * Streams NDJSON lines: chat (which conversation, sent first) / delta / wait / error / done.
 * Saved chats are listed, opened, renamed and deleted under /api/jobs/[id]/chats.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/jobs/[id]/chat">) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const job = await loadJob(ctx.params);
  if (job instanceof Response) return job;
  const body = await readJsonBody<{ message?: unknown; chatId?: unknown }>(req, 64 * 1024);
  const question = typeof body?.message === "string" ? body.message.trim() : "";
  if (!question) return fail("Type a question.");
  if (question.length > MAX_QUESTION) return fail(`Questions are limited to ${MAX_QUESTION} characters.`);

  let transcript: string;
  try {
    transcript = transcriptBody(await fs.readFile(jobPaths(job.id).transcript, "utf8"));
  } catch {
    return fail("The transcript isn't ready yet.", 409);
  }
  const settings = await readSettings();
  if (!settings.apiKey) return fail("Add your Gemini API key in Settings.", 409);

  let chatId: string;
  let chat: ChatSummary;
  let history: ChatMessage[] = [];
  if (typeof body?.chatId === "string" && body.chatId) {
    if (!isValidChatId(body.chatId)) return fail("Unknown chat.", 404);
    chatId = body.chatId;
    const thread = await getChat(job.id, chatId);
    // A chat whose first question failed was never saved; it simply starts again under the same id.
    history = thread?.messages.slice(-HISTORY_TURNS) ?? [];
    chat = thread
      ? { id: thread.id, title: thread.title, createdAt: thread.createdAt, updatedAt: thread.updatedAt, messageCount: thread.messages.length }
      : { id: chatId, title: titleFromQuestion(question), createdAt: Date.now(), updatedAt: Date.now(), messageCount: 0 };
  } else {
    chatId = newChatId();
    chat = { id: chatId, title: titleFromQuestion(question), createdAt: Date.now(), updatedAt: Date.now(), messageCount: 0 };
  }
  const ai = createClient({ apiKey: settings.apiKey, apiBaseUrl: settings.apiBaseUrl });
  const models = modelChain(settings.model, settings.fallbackModels);

  const controller = new AbortController();
  req.signal.addEventListener("abort", () => controller.abort(), { once: true });

  // Attached files go with the newest question (earlier turns stay text-only), so they are
  // always in context without being repeated for every turn of the history.
  let material: Awaited<ReturnType<typeof buildMaterialParts>>;
  try {
    material = await buildMaterialParts(ai, job.id, controller.signal);
  } catch (err) {
    return fail(redact(`Could not prepare the attached files: ${err instanceof Error ? err.message : String(err)}`), 502);
  }
  const names = material.materials.map((m) => m.name);
  const userMsg: ChatMessage = { role: "user", text: question, ts: Date.now(), ...(names.length ? { attachments: names } : {}) };
  const contents: Content[] = [
    ...history.map((m) => ({ role: m.role, parts: [{ text: m.text }] })),
    { role: "user", parts: [...material.parts, { text: question }] },
  ];
  const enc = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(c) {
      const send = (line: ChatStreamLine) => {
        try {
          c.enqueue(enc.encode(JSON.stringify(line) + "\n"));
        } catch {
          /* client went away */
        }
      };
      let answer = "";
      send({ type: "chat", chat });
      try {
        for await (const text of streamChat(ai, models, chatSystemPrompt(job.title, transcript, names), contents, {
          signal: controller.signal,
          onSwitch: (message) => send({ type: "wait", seconds: 0, reason: message }),
          maxAttempts: 5,
          onWait: (seconds, reason) => send({ type: "wait", seconds, reason }),
        })) {
          answer += text;
          send({ type: "delta", text });
        }
        send({ type: "done" });
      } catch (err) {
        if (!controller.signal.aborted) {
          send({ type: "error", message: redact(err instanceof Error ? err.message : String(err)) });
        }
      } finally {
        await material.cleanup(); // delete any files uploaded to Gemini for this question
        if (answer.trim()) {
          await appendToChat(job.id, chatId, chat.title, [userMsg, { role: "model", text: answer, ts: Date.now() }]);
        }
        try {
          c.close();
        } catch {
          /* already closed */
        }
      }
    },
    cancel() {
      controller.abort();
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform" },
  });
}
