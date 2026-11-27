import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./paths";
import { readJson, writeFileAtomic } from "./fsutil";
import type { UsageReport } from "./types";

/**
 * Per-model request counts and "daily limit reached" flags for the current quota day.
 * Gemini's free-tier daily quotas reset at midnight Pacific time, so that is our day boundary.
 * Stored in data/usage.json so a restart doesn't forget which models are used up.
 */
interface UsageState {
  day: string;
  /** Successful generation requests (failed ones like 429/503 don't use quota). */
  requests: Record<string, number>;
  exhausted: Record<string, boolean>;
  /** Model names Gemini said don't exist (skipped for the rest of the day). */
  missing?: Record<string, boolean>;
}

const FILE = path.join(DATA_DIR, "usage.json");
const g = globalThis as unknown as {
  __v2tUsage?: UsageState;
  __v2tUsageWrite?: Promise<void>;
  /** Model → time until which it is "busy" (overloaded or rate-limited); in memory only. */
  __v2tBusyUntil?: Map<string, number>;
};
const OVERLOAD_COOLDOWN_MS = 10 * 60_000;
const RATE_LIMIT_COOLDOWN_MS = 60_000;

export function pacificDay(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now); // YYYY-MM-DD
}

/** Milliseconds until the next midnight in Pacific time. */
export function msUntilReset(now = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const elapsed = (get("hour") * 3600 + get("minute") * 60 + get("second")) * 1000;
  return 24 * 3600 * 1000 - elapsed;
}

async function state(): Promise<UsageState> {
  const today = pacificDay();
  if (!g.__v2tUsage) {
    g.__v2tUsage = (await readJson<UsageState>(FILE)) ?? { day: today, requests: {}, exhausted: {} };
  }
  if (g.__v2tUsage.day !== today) g.__v2tUsage = { day: today, requests: {}, exhausted: {} };
  return g.__v2tUsage;
}

function save(s: UsageState): void {
  const prev = g.__v2tUsageWrite ?? Promise.resolve();
  g.__v2tUsageWrite = prev
    .then(async () => {
      await fs.mkdir(DATA_DIR, { recursive: true });
      await writeFileAtomic(FILE, JSON.stringify(s, null, 2));
    })
    .catch(() => undefined);
}

export async function recordRequest(model: string): Promise<void> {
  const s = await state();
  s.requests[model] = (s.requests[model] ?? 0) + 1;
  save(s);
}

export async function markExhausted(model: string): Promise<void> {
  const s = await state();
  s.exhausted[model] = true;
  save(s);
}

export async function isExhausted(model: string): Promise<boolean> {
  return Boolean((await state()).exhausted[model]);
}

export async function markMissing(model: string): Promise<void> {
  const s = await state();
  s.missing = { ...(s.missing ?? {}), [model]: true };
  save(s);
}

/** Models that can't be used today: daily quota used up, or the name doesn't exist. */
export async function isUnusable(model: string): Promise<boolean> {
  const s = await state();
  return Boolean(s.exhausted[model] || s.missing?.[model]);
}

function markBusy(model: string, ms: number): void {
  g.__v2tBusyUntil ??= new Map();
  const until = Date.now() + ms;
  g.__v2tBusyUntil.set(model, Math.max(until, g.__v2tBusyUntil.get(model) ?? 0));
}

/** Overloaded (503 etc.): try this model last for the next 10 minutes. */
export function markOverloaded(model: string): void {
  markBusy(model, OVERLOAD_COOLDOWN_MS);
}

/** Per-minute limit hit: try this model last until Gemini's suggested delay (or a minute) has passed. */
export function markRateLimited(model: string, delaySec?: number): void {
  markBusy(model, delaySec ? (delaySec + 1) * 1000 : RATE_LIMIT_COOLDOWN_MS);
}

/** Keep the user's order, but move models that are overloaded or rate-limited right now to the end. */
export function preferRested(models: string[]): string[] {
  const busy = (m: string) => Date.now() < (g.__v2tBusyUntil?.get(m) ?? 0);
  return [...models.filter((m) => !busy(m)), ...models.filter(busy)];
}

export function formatResetIn(): string {
  const mins = Math.ceil(msUntilReset() / 60000);
  const h = Math.floor(mins / 60);
  return h > 0 ? `${h} h ${mins % 60} min` : `${mins} min`;
}

export async function usageReport(models: string[]): Promise<UsageReport> {
  const s = await state();
  const names = [...new Set([...models, ...Object.keys(s.requests), ...Object.keys(s.exhausted), ...Object.keys(s.missing ?? {})])];
  return {
    day: s.day,
    resetsIn: formatResetIn(),
    models: names.map((m) => ({
      model: m,
      requests: s.requests[m] ?? 0,
      exhausted: Boolean(s.exhausted[m]),
      missing: Boolean(s.missing?.[m]),
    })),
  };
}
