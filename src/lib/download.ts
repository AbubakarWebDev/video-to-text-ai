import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { run } from "./proc";
import { requireTool } from "./system";
import type { BrowserName } from "./types";
import { cookiesFromBrowserArg } from "./browser-profiles";

export interface DownloadOptions {
  url: string;
  dir: string;
  cookiesBrowser: BrowserName;
  /** Chrome/Edge/Brave profile folder, e.g. "Profile 2". */
  cookiesProfile?: string | null;
  cookiesFile: string | null;
  /** Page the video is embedded on. Some hosts (Skool's Mux streams, Vimeo embeds) refuse requests without it. */
  referer: string | null;
  /**
   * "audio" (default): audio for transcription → source.*
   * "video": full video ≤1080p for watching → video.*
   * "video-audio": audio track to add to a silent video → video-audio.*
   */
  kind?: "audio" | "video" | "video-audio";
  signal: AbortSignal;
  log: (level: "info" | "warn" | "error", msg: string) => void;
  onProgress: (percent: number, label: string) => void;
}

export interface DownloadResult {
  file: string;
  title: string | null;
}

/** Find a finished `<prefix>.*` file in the job folder (ignores partial downloads and per-format parts). */
export type FilePrefix = "source" | "video" | "video-audio";

export async function findFinishedFile(dir: string, prefix: FilePrefix): Promise<string | null> {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const hit = names.find(
    (n) =>
      n.startsWith(`${prefix}.`) &&
      !/\.(part|ytdl|tmp)$/i.test(n) &&
      !/\.part-Frag/i.test(n) &&
      !isFormatPart(n, prefix),
  );
  return hit ? path.join(dir, hit) : null;
}

/** yt-dlp's per-format files before merging, e.g. video.fhls-2500.mp4 or source.f251.webm. */
export function isFormatPart(name: string, prefix: FilePrefix): boolean {
  return new RegExp(`^${prefix}\\.f[^.]+\\.[a-z0-9]+$`, "i").test(name);
}

export function findSourceFile(dir: string): Promise<string | null> {
  return findFinishedFile(dir, "source");
}

/** Hide signed-URL secrets (stream tokens, signatures) in anything we log or show. */
export function scrubUrlSecrets(text: string): string {
  return text.replace(/([?&](?:token|sig|signature|policy|key-pair-id|expires|hdnts|hdntl)=)[^\s&"'<>]+/gi, "$1…");
}

/**
 * Streams hosted by Skool (stream.video.skool.com, served by Mux) only play for requests coming
 * from skool.com, so send that Referer automatically when the user didn't give one.
 */
export function effectiveReferer(url: string, referer: string | null): string | null {
  if (referer) return referer;
  try {
    const host = new URL(url).hostname;
    if (host === "skool.com" || host.endsWith(".skool.com")) return "https://www.skool.com/";
  } catch {
    /* invalid URL is rejected elsewhere */
  }
  return null;
}

/**
 * Why yt-dlp failed. "unsupported", "login" and "other" are worth a second try by opening the page in a
 * browser; the rest (expired stream link, unreadable browser cookies, YouTube bot check, DRM…) are not.
 */
export type DownloadFailure = "unsupported" | "login" | "other" | "stream-forbidden" | "cookies" | "bot-check" | "js-runtime" | "drm";

export class DownloadError extends Error {
  constructor(
    message: string,
    readonly reason: DownloadFailure,
  ) {
    super(message);
    this.name = "DownloadError";
  }

  /** Could opening the page in a browser find a video that yt-dlp couldn't? */
  get browserMayHelp(): boolean {
    return this.reason === "unsupported" || this.reason === "login" || this.reason === "other";
  }
}

/** Turn yt-dlp's raw failure output into an actionable message. */
function explainFailure(tail: string[], url: string): DownloadError {
  const text = tail.join("\n");
  const rawLast = tail.filter((l) => /ERROR/i.test(l)).pop() ?? tail[tail.length - 1] ?? "unknown error";
  const last = scrubUrlSecrets(rawLast);
  const isHls = /\.m3u8(\?|$)/i.test(url);
  if (/\bDRM\b/.test(text)) {
    return new DownloadError(
      "This video is DRM-protected (encrypted), so it can't be downloaded. If you have the file, use Upload instead. " +
        `Details: ${last}`,
      "drm",
    );
  }
  if (isHls && /403|Forbidden|401/i.test(text)) {
    return new DownloadError(
      "The video server refused the stream link (403 Forbidden). These links are signed and expire after a few hours. " +
        "Paste the link of the page where the video plays instead, so the app can fetch a fresh one. " +
        `Details: ${last}`,
      "stream-forbidden",
    );
  }
  if (/cookie|DPAPI|decrypt|database is locked|Could not copy/i.test(text)) {
    return new DownloadError(
      "yt-dlp could not read the browser's cookies. On Windows, Chrome and Edge often block this " +
        "(app-bound encryption, or the browser has its cookie file locked while it is open). " +
        "Use Firefox, or export a cookies.txt with the “Get cookies.txt LOCALLY” extension and upload it. " +
        `Details: ${last}`,
      "cookies",
    );
  }
  if (/Sign in to confirm|not a bot|HTTP Error 429|Too Many Requests/i.test(text)) {
    return new DownloadError(
      "YouTube refused the download and wants proof that it isn't a bot. This also happens with public videos, " +
        "especially after several downloads from the same internet connection. Fix: open “Login for private sites”, " +
        "choose your browser (Firefox works best on Windows) or upload a cookies.txt, and start the job again; " +
        "or wait an hour and retry. " +
        `Details: ${last}`,
      "bot-check",
    );
  }
  if (/login required|private video|members-only|401|403/i.test(text)) {
    return new DownloadError(
      `This video needs you to be logged in. Use “Login for private sites” (Firefox or a cookies.txt). Details: ${last}`,
      "login",
    );
  }
  if (/JavaScript runtime|jsc|n challenge|deno/i.test(text)) {
    return new DownloadError(
      `yt-dlp needs a JavaScript runtime for YouTube. Install Deno (see Settings → System check). Details: ${last}`,
      "js-runtime",
    );
  }
  if (/Unsupported URL|No video formats found|Unable to extract|no suitable|generic/i.test(text)) {
    return new DownloadError(`yt-dlp doesn't recognise a video at this link. Details: ${last}`, "unsupported");
  }
  return new DownloadError(`Download failed: ${last}`, "other");
}

/** HLS playlists are "titled" after their file name (master, playlist…); that's not a real title. */
function usefulTitle(title: string | null): string | null {
  if (!title || title === "NA") return null;
  return /^(master|playlist|index|manifest|video|stream|prog_index|media|chunklist)(_\w+)?$/i.test(title.trim()) ? null : title;
}

export async function downloadWithYtDlp(opts: DownloadOptions): Promise<DownloadResult> {
  const ytdlp = await requireTool("yt-dlp");
  const ffmpeg = await requireTool("ffmpeg");
  const kind = opts.kind ?? "audio";
  const tag = kind === "audio" ? "" : "[video] ";

  const formatArgs =
    kind === "video"
      ? [
          // Best video up to 1080p + best audio, merged to MP4. -k keeps the parts so damaged
          // HLS fragments can be repaired and re-merged afterwards.
          "-f",
          "bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b",
          "--merge-output-format",
          "mp4",
          "-k",
          "-o",
          path.join(opts.dir, "video.%(ext)s"),
        ]
      : [
          // Audio is all transcription needs; fall back to the best combined stream if there's no audio-only one.
          "-f",
          "bestaudio/best",
          "-o",
          path.join(opts.dir, kind === "video-audio" ? "video-audio.%(ext)s" : "source.%(ext)s"),
        ];

  const args = [
    "--no-playlist",
    "--newline",
    "--no-colors",
    "--no-mtime",
    ...formatArgs,
    "--retries",
    "10",
    "--fragment-retries",
    "10",
    "--concurrent-fragments",
    "4",
    "--ffmpeg-location",
    path.dirname(ffmpeg),
    "--no-simulate",
    "--print",
    "before_dl:TITLE %(title)s",
    "--print",
    "after_move:FILE %(filepath)s",
    "--progress",
    "--progress-template",
    "download:PROGRESS %(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
  ];
  const referer = effectiveReferer(opts.url, opts.referer);
  if (referer) {
    args.push("--add-headers", `Referer:${referer}`, "--add-headers", `Origin:${new URL(referer).origin}`);
    if (kind === "audio") opts.log("info", `Sending Referer ${referer}`);
  }
  if (opts.cookiesFile) {
    args.push("--cookies", opts.cookiesFile);
  } else if (opts.cookiesBrowser !== "none") {
    args.push("--cookies-from-browser", cookiesFromBrowserArg(opts.cookiesBrowser, opts.cookiesProfile));
  }
  args.push("--", opts.url);

  let title: string | null = null;
  let file: string | null = null;
  let lastLogged = -10;

  const result = await run(ytdlp, args, {
    signal: opts.signal,
    onStdoutLine: (line) => {
      if (line.startsWith("TITLE ")) {
        title = line.slice(6).trim() || null;
        if (title && title !== "NA" && kind === "audio") opts.log("info", `Title: ${title}`);
      } else if (line.startsWith("FILE ")) {
        file = line.slice(5).trim();
      } else if (line.startsWith("PROGRESS ")) {
        const [pct, speed, eta] = line.slice(9).split("|").map((s) => s.trim());
        const percent = Number.parseFloat(pct);
        if (Number.isFinite(percent)) {
          opts.onProgress(percent, [speed, eta && eta !== "NA" ? `ETA ${eta}` : ""].filter(Boolean).join(" · "));
          if (percent - lastLogged >= 10) {
            lastLogged = Math.floor(percent / 10) * 10;
            opts.log("info", `${tag}Downloaded ${pct}${speed ? ` at ${speed}` : ""}`);
          }
        }
      } else {
        opts.log("info", tag + scrubUrlSecrets(line));
      }
    },
    onStderrLine: (line) => {
      if (/^ERROR/i.test(line)) opts.log("error", tag + scrubUrlSecrets(line));
      else if (/^WARNING/i.test(line)) opts.log("warn", tag + scrubUrlSecrets(line));
    },
  });

  if (result.code !== 0) throw explainFailure(result.stderrTail, opts.url);
  const finalFile =
    file && (await fs.stat(/*turbopackIgnore: true*/ file).catch(() => null))
      ? file
      : await findFinishedFile(opts.dir, kind === "audio" ? "source" : kind);
  if (!finalFile) throw new Error("yt-dlp finished but no downloaded file was found.");
  return { file: finalFile, title: usefulTitle(title) };
}
