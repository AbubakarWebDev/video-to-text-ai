import "server-only";
import fs from "node:fs/promises";
import { DATA_DIR, SETTINGS_FILE } from "./paths";
import { readJson, writeFileAtomic } from "./fsutil";
import type { PublicSettings } from "./types";

export interface Settings {
  apiKey: string;
  model: string;
  fallbackModels: string[];
  chunkMinutes: number;
  /** Keep the downloaded/uploaded video after the audio chunks are made. */
  keepSource: boolean;
  /** Advanced, not shown in the UI: override the Gemini API endpoint (used for offline testing). */
  apiBaseUrl?: string;
}

export const DEFAULT_SETTINGS: Settings = {
  apiKey: "",
  model: "gemini-flash-latest",
  // Each model has its own free daily quota. Names that don't exist for a key are simply skipped.
  fallbackModels: ["gemini-2.5-flash", "gemini-flash-lite-latest"],
  chunkMinutes: 30,
  keepSource: false,
};

export const CHUNK_MINUTES_MIN = 5;
export const CHUNK_MINUTES_MAX = 60;
export const MAX_FALLBACKS = 5;
const MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._\-/]{1,99}$/;

export async function readSettings(): Promise<Settings> {
  const raw = await readJson<Partial<Settings>>(SETTINGS_FILE);
  return { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
}

export function maskKey(key: string): string | null {
  if (!key) return null;
  return `${"•".repeat(10)}${key.slice(-4)}`;
}

export function toPublic(s: Settings): PublicSettings {
  return {
    configured: Boolean(s.apiKey),
    maskedKey: maskKey(s.apiKey),
    model: s.model,
    fallbackModels: s.fallbackModels,
    chunkMinutes: s.chunkMinutes,
    keepSource: s.keepSource,
  };
}

export interface SettingsInput {
  apiKey?: unknown;
  model?: unknown;
  fallbackModels?: unknown;
  chunkMinutes?: unknown;
  keepSource?: unknown;
}

/** Validate a settings update. An empty/missing apiKey keeps the saved key. */
export function validateSettingsInput(
  input: SettingsInput,
): { ok: true; value: Partial<Settings> } | { ok: false; error: string } {
  const out: Partial<Settings> = {};
  if (typeof input.apiKey === "string" && input.apiKey.trim() !== "") {
    const key = input.apiKey.trim();
    if (!/^[A-Za-z0-9_\-.]{20,200}$/.test(key)) {
      return { ok: false, error: "That doesn't look like a Gemini API key (it usually starts with “AIza”)." };
    }
    out.apiKey = key;
  }
  if (input.model !== undefined) {
    const model = String(input.model).trim().replace(/^models\//, "");
    if (!MODEL_RE.test(model)) return { ok: false, error: "Model name contains invalid characters." };
    out.model = model;
  }
  if (input.fallbackModels !== undefined) {
    const raw = Array.isArray(input.fallbackModels)
      ? input.fallbackModels.map(String)
      : String(input.fallbackModels).split(/[,\n]/);
    const list = [...new Set(raw.map((m) => m.trim().replace(/^models\//, "")).filter(Boolean))];
    if (list.length > MAX_FALLBACKS) return { ok: false, error: `Use at most ${MAX_FALLBACKS} fallback models.` };
    const bad = list.find((m) => !MODEL_RE.test(m));
    if (bad) return { ok: false, error: `Fallback model “${bad}” contains invalid characters.` };
    out.fallbackModels = list;
  }
  if (input.chunkMinutes !== undefined) {
    const n = Number(input.chunkMinutes);
    if (!Number.isInteger(n) || n < CHUNK_MINUTES_MIN || n > CHUNK_MINUTES_MAX) {
      return {
        ok: false,
        error: `Chunk length must be a whole number between ${CHUNK_MINUTES_MIN} and ${CHUNK_MINUTES_MAX} minutes.`,
      };
    }
    out.chunkMinutes = n;
  }
  if (input.keepSource !== undefined) out.keepSource = Boolean(input.keepSource);
  return { ok: true, value: out };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await readSettings()), ...patch };
  await fs.mkdir(DATA_DIR, { recursive: true });
  // 0o600: readable only by the current user on macOS/Linux (ignored on Windows).
  await writeFileAtomic(SETTINGS_FILE, JSON.stringify(next, null, 2), 0o600);
  return next;
}
