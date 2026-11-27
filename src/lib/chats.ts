import "server-only";
import { randomBytes } from "node:crypto";
import { jobPaths } from "./paths";
import { readJson, removeQuietly, writeFileAtomic } from "./fsutil";
import { serial } from "./jobs";
import type { ChatMessage, ChatSummary, ChatThread } from "./types";

// Each video (job) can have several saved conversations, kept in <job>/chats.json.
// Every change goes through `serial` so two answers finishing at once can't overwrite each other.

const CHAT_ID_RE = /^[a-z0-9]{10}$/;
const TITLE_MAX = 120;

export function isValidChatId(id: string): boolean {
  return CHAT_ID_RE.test(id);
}

export function newChatId(): string {
  return randomBytes(8).toString("hex").slice(0, 10);
}

/** A chat's default name: its first question, on one line. */
export function titleFromQuestion(question: string): string {
  const one = question.replace(/\s+/g, " ").trim();
  return one.length > 60 ? `${one.slice(0, 57).trimEnd()}…` : one || "New chat";
}

export function cleanTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const t = value.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
  return t && t.length <= TITLE_MAX ? t : null;
}

function summary(t: ChatThread): ChatSummary {
  return { id: t.id, title: t.title, createdAt: t.createdAt, updatedAt: t.updatedAt, messageCount: t.messages.length };
}

/** Read all chats; older jobs with a single chat.json are moved over the first time. Call inside `serial`. */
async function load(jobId: string): Promise<ChatThread[]> {
  const p = jobPaths(jobId);
  const threads = await readJson<ChatThread[]>(p.chats);
  if (threads) return threads;
  const legacy = await readJson<ChatMessage[]>(p.chat);
  if (!legacy?.length) return [];
  const first = legacy.find((m) => m.role === "user");
  const migrated: ChatThread[] = [
    {
      id: newChatId(),
      title: titleFromQuestion(first?.text ?? ""),
      createdAt: legacy[0].ts || Date.now(),
      updatedAt: legacy[legacy.length - 1].ts || Date.now(),
      messages: legacy,
    },
  ];
  await save(jobId, migrated);
  await removeQuietly(p.chat);
  return migrated;
}

async function save(jobId: string, threads: ChatThread[]): Promise<void> {
  await writeFileAtomic(jobPaths(jobId).chats, JSON.stringify(threads, null, 2));
}

function locked<T>(jobId: string, fn: (threads: ChatThread[]) => Promise<T>): Promise<T> {
  return serial(`chat:${jobId}`, async () => fn(await load(jobId)));
}

/** Newest activity first. */
export function listChats(jobId: string): Promise<ChatSummary[]> {
  return locked(jobId, async (threads) => threads.map(summary).sort((a, b) => b.updatedAt - a.updatedAt));
}

export function getChat(jobId: string, chatId: string): Promise<ChatThread | null> {
  return locked(jobId, async (threads) => threads.find((t) => t.id === chatId) ?? null);
}

/**
 * Add messages to a chat, creating it (with `title`) if it doesn't exist yet. A new chat is only written
 * once it has an answer, so failed first questions don't leave empty chats behind.
 */
export function appendToChat(jobId: string, chatId: string, title: string, messages: ChatMessage[]): Promise<ChatSummary> {
  return locked(jobId, async (threads) => {
    let t = threads.find((x) => x.id === chatId);
    const now = Date.now();
    if (!t) {
      t = { id: chatId, title, createdAt: messages[0]?.ts ?? now, updatedAt: now, messages: [] };
      threads.push(t);
    }
    t.messages.push(...messages);
    t.updatedAt = now;
    await save(jobId, threads);
    return summary(t);
  });
}

export function renameChat(jobId: string, chatId: string, title: string): Promise<ChatSummary | null> {
  return locked(jobId, async (threads) => {
    const t = threads.find((x) => x.id === chatId);
    if (!t) return null;
    t.title = title;
    await save(jobId, threads);
    return summary(t);
  });
}

export function deleteChat(jobId: string, chatId: string): Promise<boolean> {
  return locked(jobId, async (threads) => {
    const rest = threads.filter((x) => x.id !== chatId);
    if (rest.length === threads.length) return false;
    await save(jobId, rest);
    return true;
  });
}
