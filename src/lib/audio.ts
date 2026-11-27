import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { capture, run } from "./proc";
import { requireTool } from "./system";
import { removeQuietly } from "./fsutil";
import type { ChunkInfo } from "./types";

export async function probeDuration(file: string): Promise<number> {
  const ffprobe = await requireTool("ffprobe");
  let out: string;
  try {
    out = await capture(ffprobe, [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      file,
    ]);
  } catch (err) {
    const detail = (err as Error).message.split(file).join(path.basename(file));
    throw new Error(
      `This doesn't look like a video or audio file that ffmpeg can read (${detail}). ` +
        "If you pasted a web page link, try the video's own link or its .m3u8 URL.",
    );
  }
  const seconds = Number.parseFloat(out.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error("Could not read the media duration. Is this a valid video/audio file?");
  }
  return seconds;
}

export interface ExtractOptions {
  source: string;
  chunksDir: string;
  tmpDir: string;
  chunkSec: number;
  totalSec: number;
  signal: AbortSignal;
  log: (level: "info" | "warn" | "error", msg: string) => void;
  onProgress: (doneSec: number) => void;
}

/**
 * One ffmpeg pass: drop video, downmix to mono 16 kHz, encode 32 kbps MP3, split into
 * fixed-length pieces. ffmpeg streams the file, so memory stays flat for 4-hour inputs.
 * Writes into a temp folder and renames it at the end, so a crash never leaves half a set.
 */
export async function extractChunks(opts: ExtractOptions): Promise<ChunkInfo[]> {
  const ffmpeg = await requireTool("ffmpeg");
  await removeQuietly(opts.tmpDir);
  await fs.mkdir(opts.tmpDir, { recursive: true });

  const args = [
    "-hide_banner",
    "-nostdin",
    "-y",
    "-i",
    opts.source,
    "-map",
    "0:a:0",
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-c:a",
    "libmp3lame",
    "-b:a",
    "32k",
    "-f",
    "segment",
    "-segment_time",
    String(opts.chunkSec),
    "-reset_timestamps",
    "1",
    "-progress",
    "pipe:1",
    "-nostats",
    path.join(opts.tmpDir, "chunk_%03d.mp3"),
  ];

  let lastEmit = 0;
  const result = await run(ffmpeg, args, {
    signal: opts.signal,
    onStdoutLine: (line) => {
      const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
      if (!m) return;
      const sec = Number(m[1]) / 1_000_000;
      const now = Date.now();
      if (now - lastEmit > 500) {
        lastEmit = now;
        opts.onProgress(Math.min(sec, opts.totalSec));
      }
    },
  });
  if (result.code !== 0) {
    const tail = result.stderrTail.slice(-4).join(" | ");
    if (/matches no streams|does not contain any stream/i.test(tail)) {
      throw new Error("This file has no audio track.");
    }
    throw new Error(`ffmpeg failed: ${tail}`);
  }

  const files = (await fs.readdir(opts.tmpDir)).filter((f) => /^chunk_\d{3}\.mp3$/.test(f)).sort();
  if (files.length === 0) throw new Error("ffmpeg produced no audio chunks.");

  // Measure each chunk so timestamps line up exactly with the full video.
  const chunks: ChunkInfo[] = [];
  let start = 0;
  for (const [index, f] of files.entries()) {
    const duration = await probeDuration(path.join(opts.tmpDir, f));
    // The segmenter can leave a sliver (<2 s) at the very end; it has no speech worth sending.
    if (index > 0 && index === files.length - 1 && duration < 2) {
      await fs.rm(path.join(opts.tmpDir, f), { force: true });
      break;
    }
    chunks.push({ index, start, duration });
    start += duration;
  }

  await removeQuietly(opts.chunksDir);
  await fs.rename(opts.tmpDir, opts.chunksDir);
  opts.log("info", `Created ${chunks.length} audio chunk(s), ${Math.round(start / 60)} min total.`);
  return chunks;
}
