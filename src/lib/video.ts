import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { downloadWithYtDlp, findFinishedFile, isFormatPart, type DownloadOptions } from "./download";
import { repairIfDamaged } from "./repair";
import { capture, run } from "./proc";
import { requireTool } from "./system";
import { probeDuration } from "./audio";
import { removeQuietly } from "./fsutil";
import { formatTimestamp } from "./time";

async function streamTypes(file: string): Promise<string[]> {
  const ffprobe = await requireTool("ffprobe");
  const out = await capture(ffprobe, ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", file]);
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/** Merge a video-only and an audio-only file into `dest` without re-encoding. */
async function remerge(videoPart: string, audioPart: string, dest: string, signal: AbortSignal): Promise<void> {
  const ffmpeg = await requireTool("ffmpeg");
  const tmp = `${dest}.tmp.mp4`;
  const res = await run(
    ffmpeg,
    ["-hide_banner", "-nostdin", "-y", "-i", videoPart, "-i", audioPart, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy",
      "-movflags", "+faststart", tmp],
    { signal },
  );
  if (res.code !== 0) {
    await removeQuietly(tmp);
    throw new Error(`Could not merge the repaired video: ${res.stderrTail.slice(-2).join(" | ")}`);
  }
  await fs.rename(tmp, dest);
}

/**
 * Download the full video (≤1080p) as video.mp4 for watching. HLS fragments that arrived damaged
 * would make ffmpeg's merge stop early, so the separate parts are repaired and re-merged if needed.
 */
export async function downloadFullVideo(opts: Omit<DownloadOptions, "kind">): Promise<string> {
  const log = opts.log;
  const res = await downloadWithYtDlp({ ...opts, kind: "video" });
  const names = await fs.readdir(opts.dir);
  const parts = names.filter((n) => isFormatPart(n, "video")).map((n) => path.join(opts.dir, n));
  const repairLog = (level: "info" | "warn", msg: string) => log(level, `[video] ${msg}`);

  if (parts.length === 0) {
    // A single combined stream: repair the file itself if needed.
    await repairIfDamaged(res.file, repairLog);
  } else {
    let repairedAny = false;
    for (const p of parts) if (await repairIfDamaged(p, repairLog)) repairedAny = true;
    if (repairedAny) {
      const typed = await Promise.all(parts.map(async (p) => ({ p, types: await streamTypes(p) })));
      const v = typed.find((t) => t.types.includes("video"));
      const a = typed.find((t) => t.p !== v?.p && t.types.includes("audio"));
      if (v && a) {
        log("info", "[video] Re-merging the repaired video and audio…");
        await remerge(v.p, a.p, res.file, opts.signal);
      } else {
        log("warn", "[video] Could not tell the video and audio parts apart; the video may stop early.");
      }
    }
    for (const p of parts) await removeQuietly(p);
  }

  // Some playlists don't declare codecs, so yt-dlp may pick a video-only stream and skip the audio.
  // Make sure the saved video has sound: merge in the audio copy (or download the audio again).
  if (!(await streamTypes(res.file)).includes("audio")) {
    log("info", "[video] The video stream has no sound track; adding the audio…");
    let audio = await findFinishedFile(opts.dir, "video-audio");
    if (!audio) audio = (await downloadWithYtDlp({ ...opts, kind: "video-audio" })).file;
    await repairIfDamaged(audio, repairLog);
    await remerge(res.file, audio, res.file, opts.signal);
  }
  const leftoverAudio = await findFinishedFile(opts.dir, "video-audio");
  if (leftoverAudio) await removeQuietly(leftoverAudio);

  const duration = await probeDuration(res.file).catch(() => null);
  log("info", `Full video saved as ${path.basename(res.file)}${duration ? ` (${formatTimestamp(duration)})` : ""}.`);
  return res.file;
}
