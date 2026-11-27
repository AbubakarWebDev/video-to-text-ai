import "server-only";
import fs from "node:fs/promises";
import { run } from "./proc";
import { requireTool } from "./system";
import { removeQuietly } from "./fsutil";
import type { BrowserName } from "./types";
import { cookiesFromBrowserArg } from "./browser-profiles";

/** The cookie shape Playwright's `context.addCookies` takes. */
export interface BrowserCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
}

/** Latest expiry Playwright accepts (31 Dec 9999, in seconds). */
const MAX_EXPIRES_SEC = 253402300799;
/** Seconds between 1601-01-01 (Chrome's epoch) and 1970-01-01. */
const CHROME_EPOCH_OFFSET_SEC = 11644473600;

/**
 * A cookie expiry as Unix seconds, or null for a session cookie / a value that can't be read.
 * Exports aren't always in seconds: cookies from Chrome can carry its own timestamps (microseconds since
 * 1601), and some tools write milliseconds. Playwright rejects anything past the year 9999.
 */
export function toUnixSeconds(raw: number): number | null {
  if (!Number.isFinite(raw) || raw <= 0) return null;
  let sec = raw;
  if (sec > 1e15) sec = sec / 1e6 - CHROME_EPOCH_OFFSET_SEC; // Chrome: microseconds since 1601
  else if (sec > 1e11) sec = sec / 1000; // milliseconds
  sec = Math.floor(sec);
  return sec > 0 && sec <= MAX_EXPIRES_SEC ? sec : null;
}

/**
 * Parse a Netscape cookies.txt (the format of the "Get cookies.txt LOCALLY" extension and of yt-dlp).
 * Lines: domain, include-subdomains, path, secure, expires, name, value. "#HttpOnly_" marks HttpOnly cookies.
 */
export function parseCookiesTxt(text: string): BrowserCookie[] {
  const out: BrowserCookie[] = [];
  const nowSec = Date.now() / 1000;
  for (const raw of text.split(/\r?\n/)) {
    let line = raw;
    let httpOnly = false;
    if (line.startsWith("#HttpOnly_")) {
      httpOnly = true;
      line = line.slice("#HttpOnly_".length);
    } else if (line.startsWith("#") || !line.trim()) {
      continue;
    }
    const f = line.split("\t");
    if (f.length < 7) continue;
    const [domainRaw, subdomains, cookiePath, secure, expiresRaw, name] = f;
    const value = f.slice(6).join("\t");
    if (!domainRaw || !name) continue;
    // A leading dot makes the cookie apply to subdomains too; without it, it's for that host only.
    const bare = domainRaw.replace(/^\./, "");
    const domain = subdomains.toUpperCase() === "TRUE" ? `.${bare}` : bare;
    const expires = toUnixSeconds(Number(expiresRaw));
    if (expires !== null && expires < nowSec) continue; // already expired
    out.push({
      name,
      value,
      domain,
      path: cookiePath || "/",
      // Unknown or unusable expiry → session cookie (-1). The headless browser only lives for a minute,
      // so this changes nothing, while Playwright rejects any cookie whose expiry it can't accept.
      expires: expires ?? -1,
      httpOnly,
      secure: secure.toUpperCase() === "TRUE",
    });
  }
  return out;
}

/**
 * Copy the cookies of the user's own browser into `dest` (Netscape format) using yt-dlp, the same way
 * downloads use "Use the login from my browser". No URL is given, so nothing is downloaded.
 */
export async function exportBrowserCookies(
  browser: Exclude<BrowserName, "none">,
  profile: string | null,
  dest: string,
  signal: AbortSignal,
): Promise<BrowserCookie[]> {
  const ytdlp = await requireTool("yt-dlp");
  await removeQuietly(dest);
  try {
    const res = await run(ytdlp, ["--ignore-config", "--cookies-from-browser", cookiesFromBrowserArg(browser, profile), "--cookies", dest], {
      signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
    });
    const text = await fs.readFile(dest, "utf8").catch(() => null);
    if (text === null) {
      const detail = res.stderrTail.filter((l) => /ERROR/i.test(l)).pop() ?? res.stderrTail.pop() ?? "no details";
      throw new Error(`Could not read the cookies from ${browser}: ${detail}`);
    }
    return parseCookiesTxt(text);
  } finally {
    // Never leave a copy of the user's cookies on disk.
    await removeQuietly(dest);
  }
}

/** How many cookies apply to the site of `url` (e.g. skool.com and its subdomains). */
export function cookiesForSite(cookies: BrowserCookie[], url: string): number {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 0;
  }
  const site = host.split(".").slice(-2).join(".");
  return cookies.filter((c) => {
    const d = c.domain.replace(/^\./, "").toLowerCase();
    return d === site || d.endsWith(`.${site}`);
  }).length;
}
