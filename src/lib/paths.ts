import "server-only";
import path from "node:path";
import { randomBytes } from "node:crypto";

export const DATA_DIR = path.join(process.cwd(), "data");
export const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");

// e.g. 20261112-231500-a1b2c3 — sortable by creation time, safe as a folder name.
const JOB_ID_RE = /^\d{8}-\d{6}-[a-z0-9]{6}$/;

export function newJobId(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${date}-${time}-${randomBytes(3).toString("hex")}`;
}

export function isValidJobId(id: string): boolean {
  return JOB_ID_RE.test(id);
}

/** Resolve a job folder. Throws for anything that isn't a well-formed job id (no path traversal). */
export function jobDir(id: string): string {
  if (!isValidJobId(id)) throw new Error("Invalid job id");
  return path.join(DATA_DIR, id);
}

export function jobPaths(id: string) {
  const dir = jobDir(id);
  return {
    dir,
    job: path.join(dir, "job.json"),
    log: path.join(dir, "log.jsonl"),
    cookies: path.join(dir, "cookies.txt"),
    /** Short-lived copy of the user's browser cookies for the headless browser; deleted right after use. */
    browserCookies: path.join(dir, "browser-cookies.txt"),
    chunksDir: path.join(dir, "chunks"),
    chunksTmpDir: path.join(dir, "chunks.tmp"),
    transcript: path.join(dir, "transcript.md"),
    transcriptEn: path.join(dir, "transcript.en.md"),
    summary: path.join(dir, "summary.md"),
    /** Single conversation from older versions; moved into chats.json on first read. */
    chat: path.join(dir, "chat.json"),
    chats: path.join(dir, "chats.json"),
  };
}

export function chunkAudioName(index: number): string {
  return `chunk_${String(index).padStart(3, "0")}.mp3`;
}

export function chunkTextName(index: number, lang: "orig" | "en" = "orig"): string {
  return `chunk_${String(index).padStart(3, "0")}${lang === "en" ? ".en" : ""}.txt`;
}
