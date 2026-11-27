// Shared types used by both the server and the browser. No runtime code here.

/** "video" (optional full-video download) runs in parallel with the other steps. */
export type StepId = "download" | "video" | "audio" | "transcribe" | "translate" | "summarize";
export type StepStatus = "pending" | "running" | "done" | "skipped" | "error";
export type JobStatus =
  | "uploading"
  | "queued"
  | "running"
  | "ready"
  | "error"
  | "cancelled"
  | "interrupted";

export const BROWSERS = ["none", "chrome", "edge", "firefox", "brave"] as const;
export type BrowserName = (typeof BROWSERS)[number];

/** A Chrome / Edge / Brave profile (each has its own logins). */
export interface BrowserProfile {
  /** Folder name, e.g. "Default" or "Profile 2". */
  id: string;
  /** Name shown in the browser's profile menu. */
  name: string;
  /** Google account signed in to the profile, if any. */
  account: string | null;
  lastUsed: boolean;
}

export type JobSource =
  | { kind: "link"; url: string }
  | { kind: "upload"; fileName: string; size: number };

export interface ResolvedSource {
  /** What was handed to yt-dlp: a stream URL or an embedded player's URL. */
  url: string;
  kind: "embed" | "hls" | "dash" | "file";
  /** Page the video plays on, sent as Referer. */
  referer: string | null;
  /** e.g. "HLS stream (stream.mux.com)" or "embedded Vimeo player". */
  description: string;
  /** Title of the page, used when the job has no title. */
  pageTitle: string | null;
}

export interface ChunkInfo {
  index: number;
  /** Start of this chunk in the full video, in seconds. */
  start: number;
  duration: number;
}

export interface JobProgress {
  current: number;
  total: number;
  /** Short human-readable detail, e.g. "12.4 MiB/s" or "receiving text…". */
  label?: string;
}

export interface JobWait {
  /** Epoch ms when the retry will happen. */
  until: number;
  reason: string;
}

export interface Job {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  status: JobStatus;
  source: JobSource;
  options: {
    translate: boolean;
    cookiesBrowser: BrowserName;
    /** Chrome/Edge/Brave profile folder to take the login from (e.g. "Profile 2"). Null = Default. */
    cookiesProfile?: string | null;
    hasCookiesFile: boolean;
    /** Page the video is embedded on (sent as Referer). Optional; older jobs don't have it. */
    referer?: string | null;
    /** Also download the full video (≤1080p) to watch in the app. Links only. */
    fullVideo?: boolean;
  };
  /**
   * When yt-dlp can't use the pasted link itself, the app opens the page in a headless browser and
   * finds the video there (a stream such as .m3u8, or an embedded player). This is what it found.
   */
  resolved?: ResolvedSource | null;
  model: string;
  chunkMinutes: number;
  steps: Record<StepId, StepStatus>;
  currentStep: StepId | null;
  progress: JobProgress | null;
  /** Progress of the parallel full-video download. */
  videoProgress?: JobProgress | null;
  wait: JobWait | null;
  durationSec: number | null;
  chunks: ChunkInfo[];
  error: string | null;
  outputs: { transcript: boolean; transcriptEn: boolean; summary: boolean; video?: boolean };
  /** Every model that actually produced text for this job (main model and any fallbacks used). */
  modelsUsed?: string[];
  /** Gemini file names uploaded but not yet deleted (cleaned up on the next run if the server died). */
  geminiFiles?: string[];
}

export interface LogLine {
  ts: number;
  level: "info" | "warn" | "error";
  msg: string;
}

export interface ChatMessage {
  role: "user" | "model";
  text: string;
  ts: number;
  /** Names of the files that were attached when this question was asked. */
  attachments?: string[];
}

/** One saved conversation about a video (a job can have several). */
export interface ChatSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
}

export interface ChatThread extends Omit<ChatSummary, "messageCount"> {
  messages: ChatMessage[];
}

/** A file attached to a job's chat (PDF, slides, notes, images…). */
export interface MaterialInfo {
  id: string;
  name: string;
  ext: string;
  mime: string;
  kind: "pdf" | "image" | "text" | "docx";
  size: number;
  /** Characters of text (text files and Word documents). */
  chars?: number;
  addedAt: string;
}

export type JobEvent = { type: "job"; job: Job } | { type: "log"; line: LogLine };
/** Everything the job page's EventSource can receive (the first message is "init"). */
export type JobStreamEvent = JobEvent | { type: "init"; job: Job; logs: LogLine[] };

/** Streamed (NDJSON) chat response lines. */
export type ChatStreamLine =
  /** First line: the conversation this answer belongs to (newly created when none was given). */
  | { type: "chat"; chat: ChatSummary }
  | { type: "delta"; text: string }
  | { type: "wait"; seconds: number; reason: string }
  | { type: "error"; message: string }
  | { type: "done" };

export interface PublicSettings {
  configured: boolean;
  /** e.g. "••••••••••k3Qz" — the real key never leaves the server. */
  maskedKey: string | null;
  model: string;
  /** Tried in order when the main model's daily quota is used up, it is overloaded, or not found. */
  fallbackModels: string[];
  chunkMinutes: number;
  keepSource: boolean;
}

export interface UsageReport {
  /** Quota day (Pacific time), YYYY-MM-DD. */
  day: string;
  resetsIn: string;
  models: { model: string; requests: number; exhausted: boolean; missing: boolean }[];
}

export interface ToolStatus {
  id: "ffmpeg" | "ffprobe" | "yt-dlp" | "deno" | "browser";
  /** Display name when it differs from the id (e.g. "Chrome / Edge"). */
  label?: string;
  found: boolean;
  path: string | null;
  version: string | null;
  required: boolean;
  purpose: string;
  installCommand: string;
}

export const STEP_ORDER: StepId[] = ["download", "video", "audio", "transcribe", "translate", "summarize"];
