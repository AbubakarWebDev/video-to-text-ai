import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import type { GoogleGenAI } from "@google/genai";
import { runtime } from "./runtime";
import { getJob, log, setStep, updateJob } from "./jobs";
import { chunkAudioName, chunkTextName, jobPaths } from "./paths";
import { readSettings, type Settings } from "./settings";
import {
  DownloadError,
  downloadWithYtDlp,
  findFinishedFile,
  findSourceFile,
  scrubUrlSecrets,
  type DownloadResult,
} from "./download";
import { isDirectMediaUrl, prefersBrowser, resolveWithBrowser } from "./resolve";
import { listBrowserProfiles } from "./browser-profiles";
import { cookiesForSite, exportBrowserCookies, parseCookiesTxt, type BrowserCookie } from "./cookies";
import { downloadFullVideo } from "./video";
import { extractChunks, probeDuration } from "./audio";
import { repairIfDamaged } from "./repair";
import {
  EmptyResponseError,
  createClient,
  deleteGeminiFile,
  modelChain,
  generateText,
  transcribeAudioFile,
  type WaitHandler,
} from "./gemini";
import { summaryPrompt, transcriptionPrompt, translationPrompt } from "./prompts";
import {
  PLACEHOLDER_MARKER,
  buildTranscriptMarkdown,
  normalizeChunkText,
  placeholderParagraph,
  shiftTimestamps,
  transcriptBody,
} from "./transcript";
import { abortError, exists, isAbortError, removeQuietly, writeFileAtomic } from "./fsutil";
import { redact } from "./redact";
import { formatTimestamp } from "./time";
import type { Job, JobProgress, ResolvedSource } from "./types";

// ---------------- queue ----------------

/** Queue a job. Jobs run one at a time (kind to the Gemini free tier and to the PC). */
export async function enqueue(id: string): Promise<void> {
  const r = runtime();
  if (r.running?.id === id || r.queue.includes(id)) return;
  r.queue.push(id);
  await updateJob(id, (j) => {
    j.status = "queued";
    j.error = null;
    j.wait = null;
  });
  log(id, "info", r.running ? "Queued — waiting for the current job to finish." : "Queued.");
  void pump();
}

async function pump(): Promise<void> {
  const r = runtime();
  if (r.running) return;
  const id = r.queue.shift();
  if (!id) return;
  const controller = new AbortController();
  r.running = { id, controller };
  try {
    await runJob(id, controller.signal);
  } catch (err) {
    console.error("[worker] unexpected error", redact(String(err)));
  } finally {
    r.running = null;
    void pump();
  }
}

export async function cancel(id: string): Promise<boolean> {
  const r = runtime();
  const qi = r.queue.indexOf(id);
  if (qi >= 0) {
    r.queue.splice(qi, 1);
    await updateJob(id, (j) => {
      j.status = "cancelled";
      j.wait = null;
    });
    log(id, "warn", "Cancelled before it started.");
    return true;
  }
  if (r.running?.id === id) {
    r.running.controller.abort();
    log(id, "warn", "Cancelling…");
    return true;
  }
  return false;
}

/** Wait until a job is no longer running (used before deleting its folder). */
export async function waitUntilStopped(id: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (runtime().running?.id === id && Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, 200));
  }
}

// ---------------- pipeline ----------------

interface Ctx {
  id: string;
  signal: AbortSignal;
  settings: Settings;
  /** Main model followed by the fallbacks from Settings. */
  models: string[];
  paths: ReturnType<typeof jobPaths>;
  info: (msg: string) => void;
  warn: (msg: string) => void;
  progress: (p: JobProgress) => void;
  onWait: WaitHandler;
}

function makeCtx(id: string, signal: AbortSignal, settings: Settings): Ctx {
  let lastProgress = 0;
  return {
    id,
    signal,
    settings,
    models: modelChain(settings.model, settings.fallbackModels),
    paths: jobPaths(id),
    info: (m) => log(id, "info", m),
    warn: (m) => log(id, "warn", m),
    // Throttled: at most ~3 UI updates per second, written to disk at most once a second.
    progress: (p) => {
      const now = Date.now();
      if (now - lastProgress < 300 && p.current !== p.total) return;
      lastProgress = now;
      void updateJob(id, (j) => {
        j.progress = p;
      }, { flush: false }).catch(() => undefined);
    },
    onWait: (seconds, reason) => {
      log(id, "warn", `${reason}. Waiting ${seconds}s before retry…`);
      void updateJob(id, (j) => {
        j.wait = { until: Date.now() + seconds * 1000, reason };
      }).catch(() => undefined);
    },
  };
}

async function clearWait(id: string) {
  await updateJob(id, (j) => {
    j.wait = null;
  });
}

async function runJob(id: string, signal: AbortSignal): Promise<void> {
  const settings = await readSettings();
  const ctx = makeCtx(id, signal, settings);
  // The optional full-video download runs alongside transcription; resolves to an error message or null.
  let videoTask: Promise<string | null> = Promise.resolve(null);
  let mainError: unknown = null;
  try {
    if (!settings.apiKey) throw new Error("No Gemini API key saved. Open Settings and add one.");
    await updateJob(id, (j) => {
      j.status = "running";
      j.error = null;
      j.wait = null;
      j.model = settings.model;
    });
    ctx.info(
      ctx.models.length > 1
        ? `Started with model ${ctx.models[0]} (fallbacks: ${ctx.models.slice(1).join(", ")}).`
        : `Started with model ${ctx.models[0]}.`,
    );
    const ai = createClient({ apiKey: settings.apiKey, apiBaseUrl: settings.apiBaseUrl });
    await cleanupLeftoverFiles(ctx, ai);

    await stepDownload(ctx);
    videoTask = stepVideo(ctx).then(
      () => null,
      (err) => (signal.aborted || isAbortError(err) ? null : redact(err instanceof Error ? err.message : String(err))),
    );
    await stepAudio(ctx);
    await stepTranscribe(ctx, ai);
    await stepTranslate(ctx, ai);
    await stepSummarize(ctx, ai);
  } catch (err) {
    mainError = err;
    if (!(signal.aborted || isAbortError(err))) {
      log(id, "error", redact(err instanceof Error ? err.message : String(err)));
    }
  }

  try {
    // Never leave a download running behind a finished job.
    const job = await getJob(id);
    if (job?.steps.video === "running") {
      ctx.info(mainError ? "Letting the full video download finish…" : "Transcript is ready; waiting for the full video download to finish…");
      if (!mainError) {
        await updateJob(id, (j) => {
          j.currentStep = null;
          j.progress = null;
          j.wait = null;
        });
      }
    }
    const videoError = await videoTask;
    if (videoError) log(id, "error", `Full video download failed: ${videoError}`);

    const cancelled = signal.aborted || isAbortError(mainError);
    if (mainError) {
      const message = redact(mainError instanceof Error ? mainError.message : String(mainError));
      await updateJob(id, (j) => {
        if (j.currentStep && j.steps[j.currentStep] === "running") {
          j.steps[j.currentStep] = cancelled ? "pending" : "error";
        }
        j.status = cancelled ? "cancelled" : "error";
        j.error = cancelled ? null : message;
        j.wait = null;
        j.progress = null;
      }).catch(() => undefined);
      if (cancelled) log(id, "warn", "Cancelled. Press Resume to continue later.");
    } else if (videoError) {
      await updateJob(id, (j) => {
        j.status = "error";
        j.error = `Transcript and summary are ready, but the full video download failed: ${videoError} Press Resume to retry the video.`;
        j.currentStep = null;
        j.progress = null;
        j.wait = null;
      });
    } else {
      await updateJob(id, (j) => {
        j.status = "ready";
        j.currentStep = null;
        j.progress = null;
        j.wait = null;
      });
      ctx.info("All done ✓");
    }
  } finally {
    // Cookies are only needed for the download; never keep them around.
    if (await exists(ctx.paths.cookies)) {
      await removeQuietly(ctx.paths.cookies);
      ctx.info("Deleted the uploaded cookies file.");
    }
    await removeQuietly(ctx.paths.browserCookies);
  }
}

/** Delete Gemini uploads left behind if the server was closed in the middle of a chunk. */
async function cleanupLeftoverFiles(ctx: Ctx, ai: GoogleGenAI): Promise<void> {
  const leftovers = (await current(ctx.id)).geminiFiles ?? [];
  for (const name of leftovers) {
    const ok = await deleteGeminiFile(ai, name);
    ctx.info(ok ? `Cleaned up leftover Gemini upload ${name}.` : `Could not delete leftover ${name} (expires after 48h).`);
  }
  if (leftovers.length) {
    await updateJob(ctx.id, (j) => {
      j.geminiFiles = [];
    });
  }
}

async function current(id: string): Promise<Job> {
  const job = await getJob(id);
  if (!job) throw new Error("Job was deleted.");
  return job;
}

async function stepDownload(ctx: Ctx): Promise<void> {
  let job = await current(ctx.id);
  const audioDone = job.steps.audio === "done" && (await exists(ctx.paths.chunksDir));
  const source = await findSourceFile(ctx.paths.dir);
  if (job.steps.download === "done" && (source || audioDone)) return;

  if (job.source.kind === "upload") {
    if (source) return setStep(ctx.id, "download", "done");
    throw new Error("The uploaded file is missing. Delete this job and upload the file again.");
  }

  await setStep(ctx.id, "download", "running");
  if (job.options.hasCookiesFile && !(await exists(ctx.paths.cookies))) {
    ctx.warn("The cookies.txt for this job was already deleted; downloading without it.");
  }
  const pageUrl = job.source.url;
  let res: DownloadResult;
  let resolved: ResolvedSource | null = null;
  if ((job.resolved || prefersBrowser(pageUrl)) && !isDirectMediaUrl(pageUrl)) {
    // Pages that need the browser (this link did last time, or it's a site like Skool) skip yt-dlp's own
    // attempt. For Skool that attempt is harmful: logged out, it follows the redirect to the public About page.
    if (!job.resolved) ctx.info(`Opening ${scrubUrlSecrets(pageUrl)} in a browser to find the video…`);
    ({ res, resolved } = await downloadViaBrowser(ctx, job, null));
  } else {
    ctx.info(`Downloading ${scrubUrlSecrets(pageUrl)}`);
    try {
      res = await fetchAudio(ctx, job, pageUrl, job.options.referer ?? null);
    } catch (err) {
      const retry = err instanceof DownloadError && err.browserMayHelp && !isDirectMediaUrl(pageUrl);
      if (ctx.signal.aborted || !retry) throw err;
      ctx.warn("yt-dlp can't get the video from this link by itself. Opening the page in a browser to find it…");
      ({ res, resolved } = await downloadViaBrowser(ctx, job, err));
    }
  }
  if (job.options.fullVideo) {
    // Keep a copy of the audio for the full-video step: the video stream may come without sound,
    // and the source file itself may be deleted after audio extraction.
    await fs.copyFile(res.file, path.join(ctx.paths.dir, `video-audio${path.extname(res.file)}`));
  }
  // The full-video download still needs the cookies; they are deleted when the whole job ends.
  if (!job.options.fullVideo && (await exists(ctx.paths.cookies))) {
    await removeQuietly(ctx.paths.cookies);
    ctx.info("Deleted the uploaded cookies file.");
  }
  job = await updateJob(ctx.id, (j) => {
    j.steps.download = "done";
    if (resolved) j.resolved = resolved;
    if (!j.title.trim()) {
      // A raw stream's "title" is usually its file name; the page title is better then.
      const title = resolved?.kind === "embed" ? (res.title ?? resolved.pageTitle) : (resolved?.pageTitle ?? res.title);
      j.title = (title ?? fallbackTitle(j)).slice(0, 200);
    }
  });
  ctx.info(`Downloaded ${path.basename(res.file)}.`);
}

/** Login options for yt-dlp: the uploaded cookies.txt while it still exists, else the chosen browser. */
async function ytDlpLogin(ctx: Ctx, job: Job) {
  const hasCookies = await exists(ctx.paths.cookies);
  return {
    cookiesBrowser: hasCookies ? ("none" as const) : job.options.cookiesBrowser,
    cookiesProfile: hasCookies ? null : (job.options.cookiesProfile ?? null),
    cookiesFile: hasCookies ? ctx.paths.cookies : null,
  };
}

async function fetchAudio(ctx: Ctx, job: Job, url: string, referer: string | null): Promise<DownloadResult> {
  return downloadWithYtDlp({
    url,
    dir: ctx.paths.dir,
    ...(await ytDlpLogin(ctx, job)),
    referer,
    signal: ctx.signal,
    log: (level, msg) => log(ctx.id, level, msg),
    onProgress: (percent, label) => ctx.progress({ current: percent, total: 100, label }),
  });
}

/** The same login the downloads use, as cookies for the headless browser. */
async function cookiesForBrowser(ctx: Ctx, job: Job, pageUrl: string): Promise<BrowserCookie[]> {
  let cookies: BrowserCookie[];
  let from: string;
  if (await exists(ctx.paths.cookies)) {
    cookies = parseCookiesTxt(await fs.readFile(ctx.paths.cookies, "utf8"));
    from = "The uploaded cookies.txt";
  } else {
    const browser = job.options.cookiesBrowser;
    if (browser === "none") return [];
    const profile = job.options.cookiesProfile ?? null;
    try {
      cookies = await exportBrowserCookies(browser, profile, ctx.paths.browserCookies, ctx.signal);
    } catch (err) {
      if (ctx.signal.aborted) throw abortError();
      ctx.warn(`${redact(err instanceof Error ? err.message : String(err))} Continuing without your login.`);
      return [];
    }
    const name = profile ? ((await listBrowserProfiles(browser)).find((p) => p.id === profile)?.name ?? profile) : null;
    from = `Your ${browser}${name ? ` profile “${name}”` : ""}`;
  }
  const site = new URL(pageUrl).hostname.replace(/^www\./, "");
  if (cookiesForSite(cookies, pageUrl) === 0) {
    ctx.warn(
      `${from} has no login for ${site}, so the page opens as a logged-out visitor. ` +
        "Log in to the site in that browser profile (or choose another profile), then start a new job.",
    );
  }
  return cookies;
}

/**
 * Open the page in a headless browser, find the video it plays, and download that with yt-dlp.
 * `directError` is yt-dlp's own failure on the page link, if it was tried first.
 */
async function downloadViaBrowser(
  ctx: Ctx,
  job: Job,
  directError: DownloadError | null,
): Promise<{ res: DownloadResult; resolved: ResolvedSource }> {
  if (job.source.kind !== "link") throw new Error("Only links can be opened in a browser.");
  ctx.progress({ current: 0, total: 100, label: "looking for the video on the page" });
  const found = await resolveWithBrowser({
    pageUrl: job.source.url,
    cookies: await cookiesForBrowser(ctx, job, job.source.url),
    signal: ctx.signal,
    log: (level, msg) => log(ctx.id, level, msg),
  });

  if (found.candidates.length === 0) {
    const login = job.options.cookiesBrowser !== "none" || job.options.hasCookiesFile;
    if (found.redirectedTo) {
      const where = new URL(found.redirectedTo);
      throw new Error(
        `The site showed ${where.hostname}${where.pathname} instead of the page you pasted, which means it doesn't see you ` +
          "as logged in (Skool sends visitors who aren't logged in to the community's About page). " +
          (login
            ? "Check that you're logged in to this site in the browser profile you chose under “Private or restricted video?”, " +
              "or choose another profile, then start a new job."
            : "Open “Private or restricted video?”, choose the browser (and profile) you're logged in with, and start a new job."),
      );
    }
    if (found.loginWall) {
      throw new Error(
        login
          ? "The page still asks for a login, so the video couldn't be found. Make sure you're logged in to this site " +
              "in the browser you chose (or export a fresh cookies.txt), then start a new job."
          : "This page needs a login. Open “Private or restricted video?”, choose the browser you're logged in with " +
              "(or upload a cookies.txt), and start a new job.",
      );
    }
    if (found.drm) {
      throw new Error("This page plays its video with DRM (encryption), so it can't be downloaded. If you have the file, use Upload instead.");
    }
    throw new Error(
      "No video was found on this page. If the video only shows after logging in, use “Private or restricted video?”. " +
        "Otherwise download the video another way and use Upload." +
        (directError ? ` (yt-dlp said: ${directError.message})` : ""),
    );
  }

  let lastError: unknown = null;
  for (const c of found.candidates.slice(0, 3)) {
    if (ctx.signal.aborted) throw abortError();
    const referer = job.options.referer ?? c.referer;
    ctx.info(`Downloading the ${c.description}…`);
    try {
      const res = await fetchAudio(ctx, job, c.url, referer);
      return {
        res,
        resolved: { url: c.url, kind: c.kind, referer, description: c.description, pageTitle: found.pageTitle },
      };
    } catch (err) {
      if (ctx.signal.aborted || isAbortError(err)) throw err;
      lastError = err;
      ctx.warn(`Couldn't download the ${c.description}: ${redact(err instanceof Error ? err.message : String(err))}`);
    }
  }
  throw lastError;
}

/** Optional: download the full video for watching. Runs in parallel with audio/transcription. */
async function stepVideo(ctx: Ctx): Promise<void> {
  const job = await current(ctx.id);
  if (job.source.kind !== "link" || !job.options.fullVideo) return;
  if (job.steps.video === "done" && (await findFinishedFile(ctx.paths.dir, "video"))) return;

  await updateJob(ctx.id, (j) => {
    j.steps.video = "running";
    j.videoProgress = null;
  });
  ctx.info("Downloading the full video in the background (up to 1080p); transcription continues meanwhile.");
  let last = 0;
  try {
    // If the page had to be opened in a browser, download what was found there.
    await downloadFullVideo({
      url: job.resolved?.url ?? job.source.url,
      dir: ctx.paths.dir,
      ...(await ytDlpLogin(ctx, job)),
      referer: job.resolved ? job.resolved.referer : (job.options.referer ?? null),
      signal: ctx.signal,
      log: (level, msg) => log(ctx.id, level, msg),
      onProgress: (percent, label) => {
        const now = Date.now();
        if (now - last < 500 && percent < 100) return;
        last = now;
        void updateJob(ctx.id, (j) => {
          j.videoProgress = { current: percent, total: 100, label };
        }, { flush: false }).catch(() => undefined);
      },
    });
    await updateJob(ctx.id, (j) => {
      j.steps.video = "done";
      j.videoProgress = null;
      j.outputs.video = true;
    });
  } catch (err) {
    await updateJob(ctx.id, (j) => {
      j.steps.video = ctx.signal.aborted ? "pending" : "error";
      j.videoProgress = null;
    }).catch(() => undefined);
    throw err;
  }
}

function fallbackTitle(job: Job): string {
  const date = new Date(job.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  try {
    const host = job.source.kind === "link" ? new URL(job.source.url).hostname.replace(/^www\./, "") : "upload";
    return `Video from ${host} (${date})`;
  } catch {
    return `Video (${date})`;
  }
}

async function stepAudio(ctx: Ctx): Promise<void> {
  const job = await current(ctx.id);
  const audioDone = job.steps.audio === "done" && job.chunks.length > 0 && (await exists(ctx.paths.chunksDir));
  const source = await findSourceFile(ctx.paths.dir);

  // A truncated HLS fragment makes the file look much shorter than the video. Fix it before extracting;
  // for older jobs whose chunks came from a damaged file, redo the audio from the repaired file.
  const repaired = source ? await repairIfDamaged(source, (level, msg) => log(ctx.id, level, msg)) : null;
  if (audioDone && !repaired) return;
  if (audioDone && repaired) {
    ctx.warn("The earlier audio chunks came from the damaged file, so audio and transcript will be redone.");
  }

  if (!source) {
    // Source was removed after an earlier run; fetch it again on the next Resume.
    await updateJob(ctx.id, (j) => {
      j.steps.download = "pending";
    });
    throw new Error("The source video is missing. Press Resume to download it again.");
  }
  await setStep(ctx.id, "audio", "running");
  const duration = await probeDuration(source);
  await updateJob(ctx.id, (j) => {
    j.durationSec = duration;
  });
  ctx.info(`Duration ${formatTimestamp(duration)}. Extracting mono 16 kHz audio in ${job.chunkMinutes}-minute chunks…`);

  const chunks = await extractChunks({
    source,
    chunksDir: ctx.paths.chunksDir,
    tmpDir: ctx.paths.chunksTmpDir,
    chunkSec: job.chunkMinutes * 60,
    totalSec: duration,
    signal: ctx.signal,
    log: (level, msg) => log(ctx.id, level, msg),
    onProgress: (sec) =>
      ctx.progress({ current: Math.round(sec), total: Math.round(duration), label: formatTimestamp(sec) }),
  });
  await updateJob(ctx.id, (j) => {
    j.chunks = chunks;
    j.steps.audio = "done";
    j.progress = null;
  });
  if (!ctx.settings.keepSource) {
    await removeQuietly(source);
    ctx.info("Removed the source video to save disk space (audio chunks are kept).");
  }
}

async function isUsableChunkText(file: string): Promise<boolean> {
  try {
    const text = await fs.readFile(file, "utf8");
    return text.trim().length > 0 && !text.includes(PLACEHOLDER_MARKER);
  } catch {
    return false;
  }
}

async function stepTranscribe(ctx: Ctx, ai: GoogleGenAI): Promise<void> {
  let job = await current(ctx.id);
  const tail = job.chunks[job.chunks.length - 1];
  if (job.chunks.length > 1 && tail.duration < 2) {
    // A sub-2-second sliver at the end has nothing to transcribe (older jobs may still have one).
    job = await updateJob(ctx.id, (j) => {
      j.chunks = j.chunks.slice(0, -1);
    });
  }
  const { chunks } = job;
  const n = chunks.length;
  await setStep(ctx.id, "transcribe", "running");
  let changed = false;

  for (const chunk of chunks) {
    const txt = path.join(ctx.paths.chunksDir, chunkTextName(chunk.index));
    if (await isUsableChunkText(txt)) continue;
    changed = true;
    const range = `${formatTimestamp(chunk.start)}–${formatTimestamp(chunk.start + chunk.duration)}`;
    ctx.progress({ current: chunk.index, total: n, label: `chunk ${chunk.index + 1} of ${n} · uploading` });
    ctx.info(`Transcribing chunk ${chunk.index + 1} of ${n} (${range})…`);

    let body: string;
    try {
      const res = await transcribeAudioFile(
        ai,
        ctx.models,
        path.join(ctx.paths.chunksDir, chunkAudioName(chunk.index)),
        transcriptionPrompt(chunk.index + 1, n, chunk.duration),
        {
          signal: ctx.signal,
          onWait: ctx.onWait,
          onSwitch: ctx.warn,
          onDelta: (chars) =>
            ctx.progress({
              current: chunk.index,
              total: n,
              label: `chunk ${chunk.index + 1} of ${n} · ${chars.toLocaleString()} characters received`,
            }),
          log: ctx.info,
          onUploaded: async (name) => {
            await updateJob(ctx.id, (j) => {
              j.geminiFiles = [...(j.geminiFiles ?? []), name];
            });
          },
          onDeleted: async (name) => {
            await updateJob(ctx.id, (j) => {
              j.geminiFiles = (j.geminiFiles ?? []).filter((n) => n !== name);
            });
          },
        },
      );
      if (res.finishReason === "MAX_TOKENS") {
        ctx.warn(
          `Chunk ${chunk.index + 1} hit Gemini's output limit, so its end may be cut off. ` +
            "Use a shorter chunk length in Settings for very dense talks.",
        );
      }
      body = shiftTimestamps(normalizeChunkText(res.text), chunk.start, chunk.duration);
      await noteModelUsed(ctx, res.model);
    } catch (err) {
      if (!(err instanceof EmptyResponseError)) throw err;
      ctx.warn(`Chunk ${chunk.index + 1}: ${err.message} Continuing with the next chunk.`);
      body = placeholderParagraph(chunk.start, err.reason);
    }
    await writeFileAtomic(txt, body);
    await removeQuietly(path.join(ctx.paths.chunksDir, chunkTextName(chunk.index, "en"))); // stale translation
    await clearWait(ctx.id);
    ctx.progress({ current: chunk.index + 1, total: n, label: `chunk ${chunk.index + 1} of ${n} done` });
    ctx.info(`Chunk ${chunk.index + 1} of ${n} done (${body.length.toLocaleString()} characters).`);
  }

  await writeTranscript(ctx, "orig");
  await updateJob(ctx.id, (j) => {
    j.steps.transcribe = "done";
    j.outputs.transcript = true;
    j.progress = null;
    // New text since the last run → translation and summary must be redone.
    if (changed) {
      if (j.options.translate) j.steps.translate = "pending";
      j.steps.summarize = "pending";
    }
  });

}

async function writeTranscript(ctx: Ctx, lang: "orig" | "en"): Promise<void> {
  const job = await current(ctx.id);
  const texts = await Promise.all(
    job.chunks.map((c) => fs.readFile(path.join(ctx.paths.chunksDir, chunkTextName(c.index, lang)), "utf8")),
  );
  const md = buildTranscriptMarkdown({
    title: job.title || "Untitled",
    source: job.source.kind === "link" ? job.source.url : job.source.fileName,
    durationSec: job.durationSec,
    model: (job.modelsUsed?.length ? job.modelsUsed : [job.model]).join(", "),
    language: lang === "en" ? "English (translated)" : "Urdu / English (original)",
    chunks: texts,
  });
  await writeFileAtomic(lang === "en" ? ctx.paths.transcriptEn : ctx.paths.transcript, md);
}

async function stepTranslate(ctx: Ctx, ai: GoogleGenAI): Promise<void> {
  const job = await current(ctx.id);
  if (!job.options.translate) return;
  if (job.steps.translate === "done" && (await exists(ctx.paths.transcriptEn))) return;
  await setStep(ctx.id, "translate", "running");
  const n = job.chunks.length;
  for (const chunk of job.chunks) {
    const out = path.join(ctx.paths.chunksDir, chunkTextName(chunk.index, "en"));
    if (await isUsableChunkText(out)) continue;
    const source = await fs.readFile(path.join(ctx.paths.chunksDir, chunkTextName(chunk.index)), "utf8");
    ctx.info(`Translating chunk ${chunk.index + 1} of ${n} to English…`);
    ctx.progress({ current: chunk.index, total: n, label: `chunk ${chunk.index + 1} of ${n}` });
    let text: string;
    try {
      const res = await generateText(ai, ctx.models, translationPrompt(), source, {
        signal: ctx.signal,
        onWait: ctx.onWait,
        onSwitch: ctx.warn,
        onDelta: (chars) =>
          ctx.progress({ current: chunk.index, total: n, label: `chunk ${chunk.index + 1} of ${n} · ${chars.toLocaleString()} characters` }),
      });
      text = normalizeChunkText(res.text);
      await noteModelUsed(ctx, res.model);
    } catch (err) {
      if (!(err instanceof EmptyResponseError)) throw err;
      ctx.warn(`Translation of chunk ${chunk.index + 1}: ${err.message}`);
      text = placeholderParagraph(chunk.start, err.reason);
    }
    await writeFileAtomic(out, text);
    await clearWait(ctx.id);
  }
  await writeTranscript(ctx, "en");
  await updateJob(ctx.id, (j) => {
    j.steps.translate = "done";
    j.outputs.transcriptEn = true;
    j.progress = null;
  });
}

async function stepSummarize(ctx: Ctx, ai: GoogleGenAI): Promise<void> {
  const job = await current(ctx.id);
  if (job.steps.summarize === "done" && (await exists(ctx.paths.summary))) return;
  await setStep(ctx.id, "summarize", "running");
  const transcript = transcriptBody(await fs.readFile(ctx.paths.transcript, "utf8"));
  ctx.info(`Summarizing ${transcript.length.toLocaleString()} characters of transcript…`);
  const res = await generateText(ai, ctx.models, summaryPrompt(job.title || "Untitled"), transcript, {
    signal: ctx.signal,
    onWait: ctx.onWait,
    onSwitch: ctx.warn,
    onDelta: (chars) => ctx.progress({ current: 0, total: 0, label: `${chars.toLocaleString()} characters written` }),
  });
  await noteModelUsed(ctx, res.model);
  const md = `# Summary — ${job.title || "Untitled"}\n\n${normalizeSummary(res.text)}\n`;
  await writeFileAtomic(ctx.paths.summary, md);
  await updateJob(ctx.id, (j) => {
    j.steps.summarize = "done";
    j.outputs.summary = true;
    j.progress = null;
    j.wait = null;
  });
}

/** Remember which models produced this job's text (shown in transcript.md and the job header). */
async function noteModelUsed(ctx: Ctx, model: string): Promise<void> {
  await updateJob(ctx.id, (j) => {
    if (!j.modelsUsed?.includes(model)) j.modelsUsed = [...(j.modelsUsed ?? []), model];
  });
  if (model !== ctx.models[0]) ctx.info(`Used fallback model ${model}.`);
}

function normalizeSummary(text: string): string {
  return text.replace(/^\s*```[a-z]*\s*\n?/i, "").replace(/\n?```\s*$/i, "").trim();
}
