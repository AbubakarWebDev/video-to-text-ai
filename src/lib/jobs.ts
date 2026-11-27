import "server-only";
import fs from "node:fs/promises";
import { DATA_DIR, isValidJobId, jobPaths, newJobId } from "./paths";
import { readJson, removeQuietly, writeFileAtomic } from "./fsutil";
import { publish } from "./events";
import { isActive } from "./runtime";
import { redact } from "./redact";
import type { BrowserName, Job, JobSource, LogLine, StepId } from "./types";

interface Store {
  cache: Map<string, Job>;
  writeTimers: Map<string, NodeJS.Timeout>;
  chains: Map<string, Promise<unknown>>;
}
const g = globalThis as unknown as { __v2tStore?: Store };
function store(): Store {
  g.__v2tStore ??= { cache: new Map(), writeTimers: new Map(), chains: new Map() };
  return g.__v2tStore;
}

/** Run `fn` after every earlier task for the same key (serialises file writes per job). */
export function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const s = store();
  const prev = s.chains.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  s.chains.set(key, next.catch(() => undefined));
  return next;
}

async function persist(job: Job): Promise<void> {
  const p = jobPaths(job.id);
  await serial(`job:${job.id}`, async () => {
    if (!(await fs.stat(p.dir).catch(() => null))) return; // deleted meanwhile
    await writeFileAtomic(p.job, JSON.stringify(job, null, 2));
  });
}

export interface CreateJobInput {
  title: string;
  source: JobSource;
  translate: boolean;
  cookiesBrowser: BrowserName;
  cookiesProfile: string | null;
  cookiesTxt: string | null;
  referer: string | null;
  fullVideo: boolean;
  model: string;
  chunkMinutes: number;
}

export async function createJob(input: CreateJobInput): Promise<Job> {
  const id = newJobId();
  const p = jobPaths(id);
  await fs.mkdir(p.dir, { recursive: true });
  if (input.cookiesTxt) await fs.writeFile(p.cookies, input.cookiesTxt, { mode: 0o600 });
  const now = new Date().toISOString();
  const job: Job = {
    id,
    title: input.title,
    createdAt: now,
    updatedAt: now,
    status: input.source.kind === "upload" ? "uploading" : "queued",
    source: input.source,
    options: {
      translate: input.translate,
      cookiesBrowser: input.cookiesBrowser,
      cookiesProfile: input.cookiesProfile,
      hasCookiesFile: Boolean(input.cookiesTxt),
      referer: input.referer,
      fullVideo: input.fullVideo,
    },
    model: input.model,
    chunkMinutes: input.chunkMinutes,
    steps: {
      download: "pending",
      video: input.fullVideo ? "pending" : "skipped",
      audio: "pending",
      transcribe: "pending",
      translate: input.translate ? "pending" : "skipped",
      summarize: "pending",
    },
    currentStep: null,
    progress: null,
    wait: null,
    durationSec: null,
    chunks: [],
    error: null,
    outputs: { transcript: false, transcriptEn: false, summary: false },
  };
  store().cache.set(id, job);
  await persist(job);
  return job;
}

/** Jobs left "running" by a previous server process can't be running now: mark them resumable. */
function reconcile(job: Job): Job {
  if (isActive(job.id)) return job;
  if (job.status === "running" || job.status === "queued") {
    job.status = "interrupted";
    job.error = "The server stopped while this job was running. Press Resume to continue.";
  } else if (job.status === "uploading") {
    job.status = "error";
    job.error = "The upload did not finish. Delete this job and upload the file again.";
  } else {
    return job;
  }
  job.wait = null;
  job.progress = null;
  job.videoProgress = null;
  for (const step of Object.keys(job.steps) as (keyof Job["steps"])[]) {
    if (job.steps[step] === "running") job.steps[step] = "pending";
  }
  job.currentStep = null;
  return job;
}

export async function getJob(id: string): Promise<Job | null> {
  if (!isValidJobId(id)) return null;
  const s = store();
  // Cached jobs belong to this server process, so their status is accurate.
  const cached = s.cache.get(id);
  if (cached) return cached;
  // A job only read from disk was last touched by an earlier process: fix stale statuses.
  const fromDisk = await readJson<Job>(jobPaths(id).job);
  if (!fromDisk) return null;
  const job = reconcile(fromDisk);
  s.cache.set(id, job);
  return job;
}

/**
 * Mutate a job, notify listeners, and save it. Frequent progress updates pass `flush: false`
 * and are written at most once per second.
 */
export async function updateJob(
  id: string,
  mutate: (job: Job) => void,
  opts: { flush?: boolean } = { flush: true },
): Promise<Job> {
  const job = await getJob(id);
  if (!job) throw new Error(`Job ${id} not found`);
  mutate(job);
  job.updatedAt = new Date().toISOString();
  publish(id, { type: "job", job: structuredClone(job) });

  const s = store();
  if (opts.flush === false) {
    if (!s.writeTimers.has(id)) {
      s.writeTimers.set(
        id,
        setTimeout(() => {
          s.writeTimers.delete(id);
          void persist(job).catch(() => undefined);
        }, 1000),
      );
    }
    return job;
  }
  const t = s.writeTimers.get(id);
  if (t) {
    clearTimeout(t);
    s.writeTimers.delete(id);
  }
  await persist(job);
  return job;
}

export async function setStep(id: string, step: StepId, status: Job["steps"][StepId]): Promise<void> {
  await updateJob(id, (j) => {
    j.steps[step] = status;
    if (status === "running") {
      j.currentStep = step;
      j.progress = null;
    }
  });
}

export async function listJobs(): Promise<Job[]> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const entries = await fs.readdir(DATA_DIR, { withFileTypes: true });
  const jobs = await Promise.all(
    entries.filter((e) => e.isDirectory() && isValidJobId(e.name)).map((e) => getJob(e.name)),
  );
  return jobs
    .filter((j): j is Job => j !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function deleteJobFiles(id: string): Promise<void> {
  const s = store();
  const t = s.writeTimers.get(id);
  if (t) clearTimeout(t);
  s.writeTimers.delete(id);
  s.cache.delete(id);
  await serial(`job:${id}`, () => removeQuietly(jobPaths(id).dir));
}

/**
 * Rename a job. When the job is idle, the "# Title" heading of the saved transcript and summary is
 * updated too, so downloads match. (While it runs, the worker writes those files itself; it reads the
 * job's current title, so the new name is used from then on.)
 */
export async function renameJob(id: string, title: string): Promise<Job> {
  // Files first: the page reloads them when it sees the updated job.
  if (!isActive(id)) {
    const p = jobPaths(id);
    const headings: [string, (t: string) => string][] = [
      [p.transcript, (t) => `# ${t}`],
      [p.transcriptEn, (t) => `# ${t}`],
      [p.summary, (t) => `# Summary — ${t}`],
    ];
    for (const [file, heading] of headings) {
      const text = await fs.readFile(file, "utf8").catch(() => null);
      if (text === null || !text.startsWith("# ")) continue;
      const nl = text.indexOf("\n");
      const rest = nl === -1 ? "" : text.slice(nl);
      await writeFileAtomic(file, heading(title) + rest);
    }
  }
  return updateJob(id, (j) => {
    j.title = title;
  });
}

// ---------- logs ----------

export function log(id: string, level: LogLine["level"], msg: string): void {
  const line: LogLine = { ts: Date.now(), level, msg: redact(msg).slice(0, 2000) };
  publish(id, { type: "log", line });
  void serial(`log:${id}`, () =>
    fs.appendFile(jobPaths(id).log, JSON.stringify(line) + "\n", "utf8").catch(() => undefined),
  );
}

export async function readLogs(id: string, limit = 400): Promise<LogLine[]> {
  try {
    const text = await fs.readFile(jobPaths(id).log, "utf8");
    return text
      .split("\n")
      .filter(Boolean)
      .slice(-limit)
      .map((l) => JSON.parse(l) as LogLine);
  } catch {
    return [];
  }
}


