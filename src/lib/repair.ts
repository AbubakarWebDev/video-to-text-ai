import "server-only";
import fs from "node:fs/promises";

/**
 * HLS streams (Skool/Mux, Vimeo…) are often fragmented MP4: a header followed by thousands of small
 * `moof`+`mdat` pairs. If one fragment arrives truncated, the box chain breaks and ffmpeg stops reading
 * there — a 4-hour lecture silently becomes 1h24m. These helpers detect that and rebuild the file
 * from the intact fragments (their timestamps are absolute, so playback times stay correct).
 */

const BOX_TYPES = new Set([
  "ftyp", "styp", "moov", "moof", "mdat", "sidx", "ssix", "free", "skip", "emsg", "prft", "uuid", "mfra", "meta", "pdin",
]);

interface Box {
  type: string;
  size: number;
}

/** Parse a box header at `pos`. Returns null if it isn't a plausible box. */
async function readBox(fh: fs.FileHandle, pos: number, fileSize: number): Promise<Box | null> {
  if (pos + 8 > fileSize) return null;
  const buf = Buffer.alloc(16);
  await fh.read(buf, 0, 16, pos);
  let size = buf.readUInt32BE(0);
  const type = buf.toString("latin1", 4, 8);
  if (!BOX_TYPES.has(type)) return null;
  if (size === 1) size = Number(buf.readBigUInt64BE(8));
  else if (size === 0) size = fileSize - pos; // "extends to end of file"
  if (size < 8 || pos + size > fileSize) return null;
  return { type, size };
}

export interface Mp4Check {
  /** File is ISO-BMFF (MP4/M4A) made of moof/mdat fragments. */
  fragmented: boolean;
  intact: boolean;
  brokenAt: number | null;
}

/** Walk the top-level boxes by their headers only (fast even for multi-GB files). */
export async function checkMp4(file: string): Promise<Mp4Check> {
  const fh = await fs.open(file, "r");
  try {
    const { size } = await fh.stat();
    const first = await readBox(fh, 0, size);
    if (!first || (first.type !== "ftyp" && first.type !== "styp")) {
      return { fragmented: false, intact: true, brokenAt: null }; // not MP4 (webm, ts, mkv…): nothing to do
    }
    let pos = 0;
    let sawMoof = false;
    while (pos < size) {
      const box = await readBox(fh, pos, size);
      if (!box) return { fragmented: sawMoof, intact: false, brokenAt: pos };
      if (box.type === "moof") sawMoof = true;
      pos += box.size;
    }
    return { fragmented: sawMoof, intact: true, brokenAt: null };
  } finally {
    await fh.close();
  }
}

/** Find the next valid `moof` box at or after `from`. Reads in 4 MB windows. */
async function findNextMoof(fh: fs.FileHandle, from: number, fileSize: number): Promise<number | null> {
  const WINDOW = 4 * 1024 * 1024;
  const buf = Buffer.alloc(WINDOW);
  let pos = from;
  while (pos < fileSize) {
    const { bytesRead } = await fh.read(buf, 0, WINDOW, pos);
    if (bytesRead <= 0) return null;
    let idx = buf.subarray(0, bytesRead).indexOf("moof", 0, "latin1");
    while (idx >= 0) {
      const start = pos + idx - 4;
      if (start >= from) {
        const box = await readBox(fh, start, fileSize);
        if (box?.type === "moof") return start;
      }
      idx = buf.subarray(0, bytesRead).indexOf("moof", idx + 1, "latin1");
    }
    if (bytesRead < WINDOW) return null;
    pos += bytesRead - 8; // overlap so a signature split across windows is still found
  }
  return null;
}

export interface RepairResult {
  gaps: number;
  skippedBytes: number;
}

/** Copy every intact box from `src` to `dst`, jumping over damaged bytes to the next fragment. */
export async function repairFragmentedMp4(src: string, dst: string): Promise<RepairResult> {
  const input = await fs.open(src, "r");
  const output = await fs.open(dst, "w");
  const COPY = 4 * 1024 * 1024;
  const buf = Buffer.alloc(COPY);
  let gaps = 0;
  let skippedBytes = 0;
  try {
    const { size } = await input.stat();
    let pos = 0;
    while (pos < size) {
      const box = await readBox(input, pos, size);
      if (!box) {
        const next = await findNextMoof(input, pos + 1, size);
        gaps++;
        skippedBytes += (next ?? size) - pos;
        if (next === null) break;
        pos = next;
        continue;
      }
      for (let done = 0; done < box.size; ) {
        const n = Math.min(COPY, box.size - done);
        const { bytesRead } = await input.read(buf, 0, n, pos + done);
        await output.write(buf, 0, bytesRead);
        done += bytesRead;
      }
      pos += box.size;
    }
    return { gaps, skippedBytes };
  } finally {
    await input.close();
    await output.close();
  }
}

/**
 * Repair `file` in place if it is a damaged fragmented MP4. Returns null when nothing was needed.
 * Regular (non-fragmented) files are left untouched so a truncated upload isn't made worse.
 */
export async function repairIfDamaged(
  file: string,
  log: (level: "info" | "warn", msg: string) => void,
): Promise<RepairResult | null> {
  const check = await checkMp4(file);
  if (check.intact || !check.fragmented) return null;
  log(
    "warn",
    `The downloaded file is damaged at ${(check.brokenAt! / 1e6).toFixed(1)} MB (a fragment arrived incomplete), ` +
      "so players would stop there. Rebuilding it from the intact parts…",
  );
  const tmp = `${file}.tmp`;
  const result = await repairFragmentedMp4(file, tmp);
  await fs.rename(tmp, file);
  log("info", `Repaired: skipped ${result.gaps} damaged part(s), ${(result.skippedBytes / 1024).toFixed(0)} KB in total.`);
  return result;
}
