import "server-only";
import fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebStream } from "node:stream/web";
import { createPartFromBase64, createPartFromText, createPartFromUri, type GoogleGenAI, type Part } from "@google/genai";
import { jobPaths } from "./paths";
import { readJson, removeQuietly, writeFileAtomic } from "./fsutil";
import { deleteGeminiFile, uploadFileForUse } from "./gemini";
import type { MaterialInfo } from "./types";

/**
 * Extra files (PDFs, slides, notes, images…) the user attaches to a job's chat. They are stored in
 * data/<jobId>/materials/ and sent along with every chat question until removed.
 */

export const MATERIAL_TYPES: Record<string, { mime: string; kind: MaterialInfo["kind"] }> = {
  pdf: { mime: "application/pdf", kind: "pdf" },
  png: { mime: "image/png", kind: "image" },
  jpg: { mime: "image/jpeg", kind: "image" },
  jpeg: { mime: "image/jpeg", kind: "image" },
  webp: { mime: "image/webp", kind: "image" },
  txt: { mime: "text/plain", kind: "text" },
  md: { mime: "text/markdown", kind: "text" },
  csv: { mime: "text/csv", kind: "text" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "docx" },
};
export const MAX_MATERIAL_BYTES = 50 * 1024 * 1024;
export const MAX_MATERIALS = 10;
/** Files up to this size are sent inside the request; bigger ones go through the Files API. */
const INLINE_LIMIT = 4 * 1024 * 1024;
const INLINE_TOTAL = 12 * 1024 * 1024;
/** Per-file cap for text sent to Gemini (≈100K tokens). */
const MAX_TEXT_CHARS = 400_000;

function dirs(jobId: string) {
  const dir = path.join(jobPaths(jobId).dir, "materials");
  return { dir, index: path.join(dir, "materials.json") };
}

export async function listMaterials(jobId: string): Promise<MaterialInfo[]> {
  return (await readJson<MaterialInfo[]>(dirs(jobId).index)) ?? [];
}

async function saveIndex(jobId: string, list: MaterialInfo[]): Promise<void> {
  await writeFileAtomic(dirs(jobId).index, JSON.stringify(list, null, 2));
}

function storedPath(jobId: string, m: MaterialInfo, ext = m.ext): string {
  return path.join(dirs(jobId).dir, `${m.id}.${ext}`);
}

export function materialExtension(name: string): string {
  return /\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toLowerCase() ?? "";
}

/** Stream an uploaded file to disk (never buffered in memory), then index it. */
export async function addMaterial(
  jobId: string,
  rawName: string,
  body: ReadableStream<Uint8Array>,
  declaredSize: number,
): Promise<MaterialInfo> {
  const name = rawName.replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ").trim().slice(0, 150) || "file";
  const ext = materialExtension(name);
  const type = MATERIAL_TYPES[ext];
  if (!type) {
    throw new Error(`“.${ext || "?"}” files aren't supported. Use PDF, Word (.docx), text, Markdown, CSV or an image.`);
  }
  if (declaredSize > MAX_MATERIAL_BYTES) throw new Error("Files can be at most 50 MB.");
  const existing = await listMaterials(jobId);
  if (existing.length >= MAX_MATERIALS) throw new Error(`You can attach at most ${MAX_MATERIALS} files to a chat.`);

  const { dir } = dirs(jobId);
  await fs.mkdir(dir, { recursive: true });
  const info: MaterialInfo = {
    id: randomBytes(6).toString("hex"),
    name,
    ext,
    mime: type.mime,
    kind: type.kind,
    size: 0,
    addedAt: new Date().toISOString(),
  };
  const dest = storedPath(jobId, info);
  let received = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      received += chunk.length;
      if (received > MAX_MATERIAL_BYTES) return cb(new Error("Files can be at most 50 MB."));
      cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body as unknown as NodeWebStream<Uint8Array>), counter, createWriteStream(dest));
    if (received === 0) throw new Error("The file is empty.");
    info.size = received;

    // Turn Word documents into plain text once, here, so every question can reuse it.
    if (info.kind === "docx") {
      const mammoth = await import("mammoth");
      const { value } = await mammoth.extractRawText({ path: dest });
      if (!value.trim()) throw new Error("No text could be read from this Word document.");
      await fs.writeFile(storedPath(jobId, info, "txt"), value, "utf8");
      info.chars = value.length;
    } else if (info.kind === "text") {
      info.chars = (await fs.readFile(dest, "utf8")).length;
    }
  } catch (err) {
    await removeQuietly(dest);
    await removeQuietly(storedPath(jobId, info, "txt"));
    throw err;
  }
  await saveIndex(jobId, [...(await listMaterials(jobId)), info]);
  return info;
}

export async function removeMaterial(jobId: string, id: string): Promise<boolean> {
  const list = await listMaterials(jobId);
  const m = list.find((x) => x.id === id);
  if (!m) return false;
  await removeQuietly(storedPath(jobId, m));
  await removeQuietly(storedPath(jobId, m, "txt"));
  await saveIndex(jobId, list.filter((x) => x.id !== id));
  return true;
}

function clipText(text: string): string {
  return text.length > MAX_TEXT_CHARS
    ? `${text.slice(0, MAX_TEXT_CHARS)}\n\n[… the rest of this file was cut off because it is very long …]`
    : text;
}

/**
 * Build the Gemini parts for all attached materials. Small PDFs/images go inline; large ones are
 * uploaded through the Files API for this one request — call `cleanup()` afterwards to delete them.
 */
export async function buildMaterialParts(
  ai: GoogleGenAI,
  jobId: string,
  signal: AbortSignal,
): Promise<{ parts: Part[]; materials: MaterialInfo[]; cleanup: () => Promise<void> }> {
  const materials = await listMaterials(jobId);
  const parts: Part[] = [];
  const uploaded: string[] = [];
  let inlineBytes = 0;
  try {
    for (const m of materials) {
      parts.push(createPartFromText(`--- Attached file: ${m.name} ---`));
      if (m.kind === "text" || m.kind === "docx") {
        const text = await fs.readFile(storedPath(jobId, m, m.kind === "docx" ? "txt" : m.ext), "utf8");
        parts.push(createPartFromText(clipText(text)));
      } else if (m.size <= INLINE_LIMIT && inlineBytes + m.size <= INLINE_TOTAL) {
        inlineBytes += m.size;
        const data = await fs.readFile(storedPath(jobId, m));
        parts.push(createPartFromBase64(data.toString("base64"), m.mime));
      } else {
        const file = await uploadFileForUse(ai, storedPath(jobId, m), m.mime, signal);
        uploaded.push(file.name);
        parts.push(createPartFromUri(file.uri, file.mimeType));
      }
      parts.push(createPartFromText(`--- End of ${m.name} ---`));
    }
  } catch (err) {
    await Promise.all(uploaded.map((n) => deleteGeminiFile(ai, n)));
    throw err;
  }
  return {
    parts,
    materials,
    cleanup: async () => {
      await Promise.all(uploaded.map((n) => deleteGeminiFile(ai, n)));
    },
  };
}
