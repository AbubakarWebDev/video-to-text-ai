// Input validation for new jobs. Pure functions, safe to import on server and client.
import { BROWSERS, type BrowserName, type JobSource } from "./types";

export const UPLOAD_EXTENSIONS = [
  "mp4", "mkv", "mov", "webm", "avi", "m4v", "flv", "wmv", "ts", "mts", "mpg", "mpeg", "3gp",
  "mp3", "m4a", "wav", "aac", "ogg", "opus", "flac", "wma", "amr",
] as const;

export const MAX_UPLOAD_BYTES = 100 * 1024 ** 3; // 100 GB sanity cap
export const MAX_COOKIES_BYTES = 1024 * 1024;

export interface NewJobInput {
  title: string;
  translate: boolean;
  source: JobSource;
  cookiesBrowser: BrowserName;
  /** Chrome/Edge/Brave profile folder; checked against the real profile list by the API route. */
  cookiesProfile: string | null;
  cookiesTxt: string | null;
  referer: string | null;
  fullVideo: boolean;
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export function fileExtension(name: string): string {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(name);
  return m ? m[1].toLowerCase() : "";
}

export function validateUrl(raw: string): Result<string> {
  const url = raw.trim();
  if (!url) return { ok: false, error: "Paste a video link." };
  if (url.length > 4000) return { ok: false, error: "That link is too long." };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: "That doesn't look like a valid link (it should start with https://)." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "Only http:// and https:// links are supported." };
  }
  return { ok: true, value: parsed.toString() };
}

/** A Netscape cookies.txt has 7 tab-separated fields per cookie line. */
export function looksLikeCookiesTxt(text: string): boolean {
  if (/^# (Netscape )?HTTP Cookie File/m.test(text)) return true;
  return text.split(/\r?\n/).some((l) => !l.startsWith("#") && l.split("\t").length === 7);
}

/** Trim and collapse whitespace; titles are one line of at most 200 characters. */
export function validateTitle(value: unknown): Result<string> {
  const title = typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]+/g, " ").trim().replace(/\s+/g, " ") : "";
  if (title.length > 200) return { ok: false, error: "Title must be 200 characters or fewer." };
  return { ok: true, value: title };
}

export function validateNewJob(body: unknown): Result<NewJobInput> {
  if (!body || typeof body !== "object") return { ok: false, error: "Invalid request." };
  const b = body as Record<string, unknown>;

  const checkedTitle = validateTitle(b.title);
  if (!checkedTitle.ok) return checkedTitle;
  const title = checkedTitle.value;

  const src = b.source as Record<string, unknown> | undefined;
  let source: JobSource;
  if (src?.kind === "link") {
    const v = validateUrl(String(src.url ?? ""));
    if (!v.ok) return v;
    source = { kind: "link", url: v.value };
  } else if (src?.kind === "upload") {
    const fileName = String(src.fileName ?? "").trim();
    const size = Number(src.size);
    if (!fileName || fileName.length > 255) return { ok: false, error: "Invalid file name." };
    const ext = fileExtension(fileName);
    if (!(UPLOAD_EXTENSIONS as readonly string[]).includes(ext)) {
      return { ok: false, error: `Unsupported file type ".${ext}". Use a common video or audio file.` };
    }
    if (!Number.isFinite(size) || size <= 0) return { ok: false, error: "The file is empty." };
    if (size > MAX_UPLOAD_BYTES) return { ok: false, error: "The file is larger than 100 GB." };
    source = { kind: "upload", fileName, size };
  } else {
    return { ok: false, error: "Choose a link or a file." };
  }

  const browser = String(b.cookiesBrowser ?? "none") as BrowserName;
  if (!BROWSERS.includes(browser)) return { ok: false, error: "Unknown browser for cookies." };

  let cookiesProfile: string | null = null;
  if (typeof b.cookiesProfile === "string" && b.cookiesProfile.trim()) {
    cookiesProfile = b.cookiesProfile.trim();
    if (cookiesProfile.length > 80 || /[:/\\\x00-\x1f]/.test(cookiesProfile)) return { ok: false, error: "Unknown browser profile." };
  }

  let cookiesTxt: string | null = null;
  if (typeof b.cookiesTxt === "string" && b.cookiesTxt.trim()) {
    if (b.cookiesTxt.length > MAX_COOKIES_BYTES) return { ok: false, error: "cookies.txt is too large (max 1 MB)." };
    if (!looksLikeCookiesTxt(b.cookiesTxt)) {
      return { ok: false, error: "That file doesn't look like a cookies.txt (Netscape format)." };
    }
    cookiesTxt = b.cookiesTxt;
  }

  let referer: string | null = null;
  if (typeof b.referer === "string" && b.referer.trim()) {
    const r = validateUrl(b.referer);
    if (!r.ok) return { ok: false, error: `“Page where the video plays”: ${r.error}` };
    referer = r.value;
  }

  // Login options only matter for links.
  const isLink = source.kind === "link";
  return {
    ok: true,
    value: {
      title,
      translate: Boolean(b.translate),
      source,
      cookiesBrowser: isLink && !cookiesTxt ? browser : "none",
      cookiesProfile: isLink && !cookiesTxt && browser !== "none" ? cookiesProfile : null,
      cookiesTxt: isLink ? cookiesTxt : null,
      referer: isLink ? referer : null,
      fullVideo: isLink && Boolean(b.fullVideo),
    },
  };
}
