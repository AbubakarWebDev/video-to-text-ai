import "server-only";
import {
  ApiError,
  FileState,
  GoogleGenAI,
  createPartFromUri,
  createUserContent,
  type Content,
  type GenerateContentParameters,
} from "@google/genai";
import { isAbortError, sleep } from "./fsutil";
import { redact, registerSecret } from "./redact";
import {
  formatResetIn,
  isExhausted,
  isUnusable,
  markExhausted,
  markMissing,
  markOverloaded,
  markRateLimited,
  preferRested,
  recordRequest,
} from "./quota";

export interface GeminiConfig {
  apiKey: string;
  apiBaseUrl?: string;
}

/** Called before sleeping on a retry, so the UI can show "waiting Ns before retry". */
export type WaitHandler = (seconds: number, reason: string) => void;

export function createClient(cfg: GeminiConfig): GoogleGenAI {
  registerSecret(cfg.apiKey);
  return new GoogleGenAI({
    apiKey: cfg.apiKey,
    // The SDK defaults to the stable "v1" API, but aliases like "gemini-flash-latest"
    // (and the Files API) are only served on "v1beta".
    apiVersion: "v1beta",
    httpOptions: cfg.apiBaseUrl ? { baseUrl: cfg.apiBaseUrl } : undefined,
  });
}

/** Gemini answered but returned no text (e.g. blocked). Retryable a few times. */
export class EmptyResponseError extends Error {
  constructor(public readonly reason: string) {
    super(`Gemini returned no text (${reason}).`);
    this.name = "EmptyResponseError";
  }
}

/**
 * What kind of failure this is. "daily-quota", "not-found" and "overloaded" make the app move on to
 * the next model in the chain (chat also moves on after "rate-limit"); the rest are retried on the
 * same model or stop the job.
 */
export type ErrorKind = "daily-quota" | "rate-limit" | "overloaded" | "not-found" | "auth" | "network" | "empty" | "other";

interface ErrorInfo {
  retry: boolean;
  delaySec?: number;
  message: string;
  kind: ErrorKind;
}

/** Pull the human-readable message out of an ApiError's JSON body (Google sometimes nests JSON in JSON). */
function apiMessage(err: ApiError): string {
  let text = err.message ?? "";
  for (let depth = 0; depth < 3; depth++) {
    const start = text.indexOf("{");
    if (start < 0) break;
    try {
      const body = JSON.parse(text.slice(start)) as { error?: { message?: string } };
      if (!body.error?.message) break;
      text = body.error.message;
    } catch {
      const m = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
      if (m) text = m[1].replace(/\\"/g, '"');
      break;
    }
  }
  return text.replace(/\s+/g, " ").trim();
}

export function classifyError(err: unknown, model?: string): ErrorInfo {
  if (err instanceof EmptyResponseError) return { retry: true, delaySec: 5, message: err.message, kind: "empty" };
  if (err instanceof ApiError) {
    const msg = apiMessage(err);
    const raw = err.message ?? "";
    if (err.status === 429) {
      // "PerDay" = the daily quota; "limit: 0" = this model has no free-tier quota at all.
      if (/PerDay|limit:\s*0\b/i.test(raw)) {
        return {
          retry: false,
          kind: "daily-quota",
          message: `Gemini's free-tier daily limit for ${model ?? "this model"} is used up (resets at midnight Pacific time).`,
        };
      }
      const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(raw) ?? /retry in (\d+(?:\.\d+)?)\s*s/i.exec(raw);
      return {
        retry: true,
        kind: "rate-limit",
        delaySec: m ? Math.ceil(Number(m[1])) : undefined,
        message: `Rate-limited by Gemini (${model ? `${model}'s ` : ""}per-minute limit)`,
      };
    }
    if ([500, 502, 503, 504].includes(err.status)) {
      // Keep Gemini's own reason (e.g. "high demand") so the log explains the 503.
      const reason = msg.slice(0, 200);
      return {
        retry: true,
        kind: "overloaded",
        message: `${model ?? "Gemini"} is temporarily unavailable (${err.status}${reason ? `: ${reason}` : ""})`,
      };
    }
    if (err.status === 400 && /API key not valid|API_KEY_INVALID/i.test(raw)) {
      return { retry: false, kind: "auth", message: "Gemini rejected the API key. Update it in Settings." };
    }
    if (err.status === 403) {
      return { retry: false, kind: "auth", message: `Gemini denied access (403): ${msg}. Check the API key in Settings.` };
    }
    if (err.status === 404) {
      return {
        retry: false,
        kind: "not-found",
        message: `Model "${model ?? "?"}" was not found. Check the model names in Settings. (${msg})`,
      };
    }
    return { retry: false, kind: "other", message: `Gemini error ${err.status}: ${msg}` };
  }
  const e = err as { message?: string; code?: string; cause?: { code?: string } };
  const text = `${e?.message ?? ""} ${e?.code ?? ""} ${e?.cause?.code ?? ""}`;
  if (/fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|terminated|UND_ERR|network/i.test(text)) {
    return { retry: true, kind: "network", message: "Network problem talking to Gemini" };
  }
  return { retry: false, kind: "other", message: e?.message ?? String(err) };
}

export class GeminiError extends Error {
  constructor(
    message: string,
    public readonly kind: ErrorKind = "other",
    /** For rate limits: how long Gemini asked us to wait. */
    public readonly delaySec?: number,
  ) {
    super(redact(message));
    this.name = "GeminiError";
  }
}

export interface RetryOptions {
  signal: AbortSignal;
  onWait?: WaitHandler;
  maxAttempts?: number;
  model?: string;
  /** Kinds that fail at once instead of being retried (so the caller can switch models). */
  failFast?: ReadonlySet<ErrorKind>;
}

/** Retry with exponential backoff, honouring Gemini's suggested retryDelay on 429s. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  const max = opts.maxAttempts ?? 8;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (opts.signal.aborted || isAbortError(err)) throw err;
      const info = classifyError(err, opts.model);
      // An empty answer is usually deterministic (e.g. silence or a blocked chunk): try only 3 times.
      const limit = err instanceof EmptyResponseError ? Math.min(max, 3) : max;
      if (!info.retry || attempt >= limit || opts.failFast?.has(info.kind)) {
        if (err instanceof EmptyResponseError) throw err;
        const message = attempt > 1 ? `${info.message} (gave up after ${attempt} attempts)` : info.message;
        throw new GeminiError(message, info.kind, info.delaySec);
      }
      const backoff = err instanceof EmptyResponseError ? 5 : Math.min(120, 5 * 2 ** (attempt - 1));
      const wait = Math.max(info.delaySec != null ? info.delaySec + 1 : 0, backoff) + Math.floor(Math.random() * 3);
      opts.onWait?.(wait, `${info.message} — attempt ${attempt + 1} of ${limit}`);
      await sleep(wait * 1000, opts.signal);
    }
  }
}

// ---------------- model chain ----------------

/** Failures that make the app try the next model instead of stopping. */
const SWITCH_KINDS: ReadonlySet<ErrorKind> = new Set(["daily-quota", "not-found", "overloaded"]);

/** Main model first, then fallbacks; duplicates removed. */
export function modelChain(primary: string, fallbacks: string[] = []): string[] {
  return [...new Set([primary, ...fallbacks].map((m) => m.trim()).filter(Boolean))];
}

function allUsedUp(models: string[]): GeminiError {
  return new GeminiError(
    `No model in Settings (${models.join(", ")}) can be used right now: their free daily quotas are used up ` +
      "(or the names don't exist). Quotas reset at midnight " +
      `Pacific time (in about ${formatResetIn()}); press Resume then — finished chunks are kept. ` +
      "Or add another model under “Fallback models” in Settings.",
    "daily-quota",
  );
}

function allBusy(models: string[]): GeminiError {
  return new GeminiError(
    `Every model (${models.join(", ")}) hit its per-minute limit. Wait a minute and ask again. ` +
      "Long transcripts use a lot of each model's per-minute token allowance, so add more fallback models " +
      "in Settings if this keeps happening.",
    "rate-limit",
  );
}

const SWITCH_REASON: Partial<Record<ErrorKind, string>> = {
  "daily-quota": "daily free quota is used up",
  "not-found": "model isn't available",
  overloaded: "overloaded right now",
  "rate-limit": "hit its per-minute limit",
};

export interface ChainOptions {
  /** Told when the app moves on to the next model. */
  onSwitch?: (message: string) => void;
  /**
   * Also move on when a model hits its per-minute limit, instead of waiting for it (used by chat,
   * where someone is waiting for the answer).
   */
  switchOnRateLimit?: boolean;
}

/**
 * Run `run(model)` with the first usable model; on a daily-quota, overload or not-found failure,
 * move on to the next one. Models that hit their daily limit are skipped until the quota resets.
 */
export async function withModelFallback<T>(
  models: string[],
  run: (model: string, isLast: boolean) => Promise<T>,
  opts: ChainOptions = {},
): Promise<{ value: T; model: string }> {
  const usable: string[] = [];
  for (const m of preferRested(models)) if (!(await isUnusable(m))) usable.push(m);
  if (usable.length === 0) throw allUsedUp(models);

  for (let i = 0; i < usable.length; i++) {
    const model = usable[i];
    const isLast = i === usable.length - 1;
    try {
      return { value: await run(model, isLast), model };
    } catch (err) {
      if (!(err instanceof GeminiError)) throw err;
      const switchable = SWITCH_KINDS.has(err.kind) || (opts.switchOnRateLimit && err.kind === "rate-limit");
      if (!switchable) throw err;
      if (err.kind === "daily-quota") await markExhausted(model);
      if (err.kind === "not-found") await markMissing(model);
      if (err.kind === "overloaded") markOverloaded(model);
      if (err.kind === "rate-limit") markRateLimited(model, err.delaySec);
      if (isLast) {
        if (err.kind === "daily-quota") throw allUsedUp(models);
        if (err.kind === "rate-limit" && usable.length > 1) throw allBusy(usable);
        throw err;
      }
      opts.onSwitch?.(`${model}: ${SWITCH_REASON[err.kind]}. Switching to ${usable[i + 1]}.`);
    }
  }
  throw allUsedUp(models); // unreachable
}

/** With fallbacks available, give up on an overloaded model sooner and try the next one. */
function attemptsFor(isLast: boolean, max = 8): number {
  return isLast ? max : 3;
}

async function collectStream(
  ai: GoogleGenAI,
  params: GenerateContentParameters,
  onDelta?: (totalChars: number) => void,
): Promise<{ text: string; finishReason: string }> {
  const stream = await ai.models.generateContentStream(params);
  await recordRequest(params.model); // counted only once Gemini accepted the request
  let text = "";
  let finishReason = "UNKNOWN";
  let blockReason: string | undefined;
  for await (const chunk of stream) {
    const t = chunk.text;
    if (t) {
      text += t;
      onDelta?.(text.length);
    }
    finishReason = chunk.candidates?.[0]?.finishReason ?? finishReason;
    blockReason = chunk.promptFeedback?.blockReason ?? blockReason;
  }
  if (!text.trim()) throw new EmptyResponseError(blockReason ?? finishReason);
  return { text, finishReason };
}

export interface GenerateOptions extends RetryOptions, ChainOptions {
  onDelta?: (totalChars: number) => void;
}

export interface GenerateResult {
  text: string;
  finishReason: string;
  /** The model that actually produced the text (may be a fallback). */
  model: string;
}

/** Text-only generation (summary, translation), streamed internally so long outputs never idle-timeout. */
export async function generateText(
  ai: GoogleGenAI,
  models: string[],
  system: string,
  userText: string,
  opts: GenerateOptions,
): Promise<GenerateResult> {
  const { value, model } = await withModelFallback(
    models,
    (m, isLast) =>
      withRetry(
        () =>
          collectStream(
            ai,
            { model: m, contents: createUserContent(userText), config: { systemInstruction: system, abortSignal: opts.signal } },
            opts.onDelta,
          ),
        { ...opts, model: m, maxAttempts: attemptsFor(isLast, opts.maxAttempts) },
      ),
    opts,
  );
  return { ...value, model };
}

/**
 * Upload a local file to the Files API and wait until Gemini can use it. The caller must delete it
 * (deleteGeminiFile) when done.
 */
export async function uploadFileForUse(
  ai: GoogleGenAI,
  filePath: string,
  mimeType: string,
  signal: AbortSignal,
): Promise<{ name: string; uri: string; mimeType: string }> {
  const uploaded = await withRetry(() => ai.files.upload({ file: filePath, config: { mimeType, abortSignal: signal } }), {
    signal,
  });
  if (!uploaded.name || !uploaded.uri) throw new GeminiError("Gemini file upload returned no file name.");
  const name = uploaded.name;
  try {
    let file = uploaded;
    const deadline = Date.now() + 5 * 60_000;
    while (file.state === FileState.PROCESSING) {
      if (Date.now() > deadline) throw new GeminiError("Gemini took too long to process the file.");
      await sleep(2000, signal);
      file = await withRetry(() => ai.files.get({ name }), { signal });
    }
    if (file.state === FileState.FAILED) throw new GeminiError("Gemini could not process this file.");
    return { name, uri: file.uri ?? uploaded.uri, mimeType };
  } catch (err) {
    await deleteGeminiFile(ai, name);
    throw err;
  }
}

/** Upload an audio chunk, wait until Gemini has processed it, transcribe it, then delete it. */
export async function transcribeAudioFile(
  ai: GoogleGenAI,
  models: string[],
  filePath: string,
  prompt: string,
  opts: GenerateOptions & {
    log?: (msg: string) => void;
    /** Track uploads so a crash mid-chunk can still clean them up later. */
    onUploaded?: (name: string) => Promise<void>;
    onDeleted?: (name: string) => Promise<void>;
  },
): Promise<GenerateResult> {
  // Fail fast (before uploading) if every model is used up for today.
  const usable: string[] = [];
  for (const m of models) if (!(await isUnusable(m))) usable.push(m);
  if (usable.length === 0) throw allUsedUp(models);

  const uploaded = await withRetry(
    () => ai.files.upload({ file: filePath, config: { mimeType: "audio/mpeg", abortSignal: opts.signal } }),
    opts,
  );
  if (!uploaded.name || !uploaded.uri) throw new GeminiError("Gemini file upload returned no file name.");
  const name = uploaded.name;
  await opts.onUploaded?.(name);
  try {
    let file = uploaded;
    const deadline = Date.now() + 5 * 60_000;
    while (file.state === FileState.PROCESSING) {
      if (Date.now() > deadline) throw new GeminiError("Gemini took too long to process the audio file.");
      await sleep(2000, opts.signal);
      file = await withRetry(() => ai.files.get({ name }), opts);
    }
    if (file.state === FileState.FAILED) throw new GeminiError("Gemini could not process this audio chunk.");
    const uri = file.uri ?? uploaded.uri;
    const mime = file.mimeType ?? "audio/mpeg";

    // The uploaded file can be used with any model, so fallbacks don't re-upload.
    const { value, model } = await withModelFallback(
      models,
      (m, isLast) =>
        withRetry(
          () =>
            collectStream(
              ai,
              { model: m, contents: createUserContent([createPartFromUri(uri, mime), prompt]), config: { abortSignal: opts.signal } },
              opts.onDelta,
            ),
          { ...opts, model: m, maxAttempts: attemptsFor(isLast, opts.maxAttempts) },
        ),
      opts,
    );
    return { ...value, model };
  } finally {
    // Always clean up the uploaded copy on Google's side (also on errors/cancel).
    await deleteGeminiFile(ai, name).then((ok) => {
      opts.log?.(ok ? `Deleted uploaded file ${name} from Gemini.` : `Could not delete ${name} from Gemini (it expires automatically after 48h).`);
    });
    await opts.onDeleted?.(name);
  }
}

/** Delete an uploaded file. A 404 means it is already gone, which counts as success. */
export async function deleteGeminiFile(ai: GoogleGenAI, name: string): Promise<boolean> {
  try {
    await ai.files.delete({ name });
    return true;
  } catch (err) {
    return err instanceof ApiError && err.status === 404;
  }
}

/** Chat moves on to the next model right away instead of waiting out a rate limit or an overload. */
const CHAT_FAIL_FAST: ReadonlySet<ErrorKind> = new Set(["rate-limit", "overloaded"]);

/**
 * Streamed chat answer. Retries and model fallbacks only happen before the first token arrives.
 * A busy model is skipped at once; only the last model in the chain waits and retries.
 */
export async function* streamChat(
  ai: GoogleGenAI,
  models: string[],
  system: string,
  history: Content[],
  opts: RetryOptions & ChainOptions,
): AsyncGenerator<string> {
  const { value: stream } = await withModelFallback(
    models,
    (m, isLast) =>
      withRetry(
        async () => {
          const stream = await ai.models.generateContentStream({
            model: m,
            contents: history,
            config: { systemInstruction: system, abortSignal: opts.signal },
          });
          await recordRequest(m);
          return stream;
        },
        { ...opts, model: m, maxAttempts: attemptsFor(isLast, opts.maxAttempts), failFast: isLast ? undefined : CHAT_FAIL_FAST },
      ),
    { ...opts, switchOnRateLimit: true },
  );
  for await (const chunk of stream) {
    const t = chunk.text;
    if (t) yield t;
  }
}

export interface ModelCheck {
  model: string;
  ok: boolean;
  message: string;
}

/**
 * Cheap check of the key and every model name: fetches model metadata only, so it does not use
 * any generation quota. (It can't tell whether a model is overloaded right now.)
 */
export async function testModels(
  cfg: GeminiConfig,
  models: string[],
): Promise<{ ok: boolean; message: string; models: ModelCheck[] }> {
  const ai = createClient(cfg);
  const checks: ModelCheck[] = [];
  for (const model of models) {
    try {
      const info = await ai.models.get({ model });
      const exhausted = await isExhausted(model);
      checks.push({
        model,
        ok: true,
        message: `${info.displayName ?? model}${exhausted ? " — daily quota used up today" : ""}`,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        checks.push({ model, ok: true, message: "rate-limited right now; jobs will wait and retry" });
        continue;
      }
      const info = classifyError(err, model);
      if (info.kind === "auth") return { ok: false, message: redact(info.message), models: [] };
      checks.push({ model, ok: false, message: redact(info.message) });
    }
  }
  const good = checks.filter((c) => c.ok).length;
  return {
    ok: good > 0,
    message:
      good === checks.length
        ? `Key works. All ${good} model name(s) are valid.`
        : `Key works, but ${checks.length - good} model name(s) aren't available — fix or remove them.`,
    models: checks,
  };
}

/** Models this key can use for text generation (for the Settings suggestions). */
export async function listGenerationModels(cfg: GeminiConfig): Promise<{ name: string; displayName: string }[]> {
  const ai = createClient(cfg);
  const out: { name: string; displayName: string }[] = [];
  const pager = await ai.models.list({ config: { pageSize: 100 } });
  for await (const m of pager) {
    if (!m.name || !(m.supportedActions ?? []).includes("generateContent")) continue;
    const name = m.name.replace(/^models\//, "");
    if (/embedding|imagen|veo|tts|image|aqa|live|native-audio|robotics|computer-use/i.test(name)) continue;
    out.push({ name, displayName: m.displayName ?? name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
