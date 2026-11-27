import "server-only";
import { formatDuration, formatTimestamp } from "./time";

const TS_RE = /\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/g;

/** Clean up common model formatting quirks so every paragraph starts with "[HH:MM:SS] ". */
export function normalizeChunkText(raw: string): string {
  let text = raw.replace(/^\s*```[a-z]*\s*\n?/i, "").replace(/\n?```\s*$/i, "");
  text = text.replace(/\r\n/g, "\n");
  text = text.replace(/\*\*\s*(\[\d{1,2}:\d{2}(?::\d{2})?\])\s*\*\*/g, "$1"); // **[00:01:02]**
  text = text.replace(/^\((\d{1,2}:\d{2}(?::\d{2})?)\)/gm, "[$1]"); // (00:01:02) at line start
  text = text.replace(/\n(?=\[\d{1,2}:\d{2})/g, "\n\n"); // timestamp lines become paragraphs
  text = text.replace(/\n{3,}/g, "\n\n").trim();
  if (text && !/^\[\d{1,2}:\d{2}/.test(text)) text = `[00:00:00] ${text}`;
  return text;
}

/**
 * Convert chunk-relative timestamps into full-video time. If the model already wrote an
 * absolute time (bigger than the chunk but inside its real time window), keep it.
 */
export function shiftTimestamps(text: string, offsetSec: number, chunkDurationSec: number): string {
  return text.replace(TS_RE, (_m, a: string, b: string, c: string | undefined) => {
    const t = c !== undefined ? Number(a) * 3600 + Number(b) * 60 + Number(c) : Number(a) * 60 + Number(b);
    const looksAbsolute =
      offsetSec > 0 &&
      t > chunkDurationSec + 60 &&
      t >= offsetSec - 60 &&
      t <= offsetSec + chunkDurationSec + 60;
    return `[${formatTimestamp(looksAbsolute ? t : t + offsetSec)}]`;
  });
}

/** Marks a chunk Gemini refused/failed to transcribe; Resume retries these automatically. */
export const PLACEHOLDER_MARKER = "(Gemini returned no text for this part";

export function placeholderParagraph(startSec: number, reason: string): string {
  return `[${formatTimestamp(startSec)}] ${PLACEHOLDER_MARKER} — ${reason}. Press Resume on the job page to retry it.)`;
}

export function buildTranscriptMarkdown(opts: {
  title: string;
  source: string;
  durationSec: number | null;
  model: string;
  language: string;
  chunks: string[];
}): string {
  const header = [
    `# ${opts.title}`,
    "",
    `- Source: ${opts.source}`,
    `- Duration: ${formatDuration(opts.durationSec)}`,
    `- Language: ${opts.language}`,
    `- Transcribed with: ${opts.model}`,
    "",
    "---",
    "",
    "",
  ].join("\n");
  return header + opts.chunks.map((c) => c.trim()).join("\n\n") + "\n";
}

/** Strip the header so only timestamped paragraphs remain (used as chat/summary context). */
export function transcriptBody(markdown: string): string {
  const idx = markdown.indexOf("\n---\n");
  return idx >= 0 ? markdown.slice(idx + 5).trim() : markdown.trim();
}
