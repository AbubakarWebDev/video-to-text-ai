"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, FileAudio, Link2, Trash2, Upload } from "lucide-react";
import { Alert, Button, PageHeader, ProgressBar, StatusBadge, apiFetch } from "./ui";
import { formatDuration } from "@/lib/time";
import type { Job, StepId } from "@/lib/types";

function jobTitle(job: Job): string {
  if (job.title) return job.title;
  if (job.source.kind === "upload") return job.source.fileName;
  try {
    return new URL(job.source.url).hostname;
  } catch {
    return "Untitled";
  }
}

const STEP_VERB: Record<StepId, string> = {
  download: "Downloading",
  video: "Downloading video",
  audio: "Extracting audio",
  transcribe: "Transcribing",
  translate: "Translating",
  summarize: "Summarizing",
};

/** One-line "what is it doing right now" for running jobs. */
function liveLine(job: Job): { text: string; value: number; max: number } | null {
  if (job.status === "uploading") return { text: "Uploading…", value: 0, max: 0 };
  if (job.status === "queued") return { text: "Waiting for the current job to finish", value: 0, max: 0 };
  if (job.status !== "running" || !job.currentStep) return null;
  const p = job.progress;
  const verb = STEP_VERB[job.currentStep];
  if ((job.currentStep === "transcribe" || job.currentStep === "translate") && job.chunks.length) {
    const done = p?.current ?? 0;
    return { text: `${verb} · part ${Math.min(done + 1, job.chunks.length)} of ${job.chunks.length}`, value: done, max: job.chunks.length };
  }
  return { text: `${verb}…`, value: p?.current ?? 0, max: p?.total ?? 0 };
}

export function JobList() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setJobs(await apiFetch<Job[]>("/api/jobs"));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const tick = () =>
      apiFetch<Job[]>("/api/jobs").then(
        (j) => {
          setJobs(j);
          setError(null);
        },
        (e: Error) => setError(e.message),
      );
    void tick();
    const t = setInterval(tick, 4000); // keep statuses fresh while jobs run
    return () => clearInterval(t);
  }, []);

  async function remove(job: Job) {
    if (!confirm(`Delete “${jobTitle(job)}” and all its files? This can't be undone.`)) return;
    try {
      await apiFetch(`/api/jobs/${job.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (jobs !== null && jobs.length === 0) return <EmptyState />;

  return (
    <div className="space-y-6">
      <PageHeader title="Jobs" description="Your transcripts, summaries and chats." />

      {error ? <Alert>{error}</Alert> : null}

      {jobs === null ? (
        <div className="space-y-2 rounded-2xl border border-line bg-card p-3 shadow-card">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-4 p-2">
              <div className="skeleton h-10 w-10 !rounded-xl" />
              <div className="flex-1 space-y-2">
                <div className="skeleton h-3.5 w-2/5" />
                <div className="skeleton h-3 w-1/4" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <ul className="stagger divide-y divide-line overflow-hidden rounded-2xl border border-line bg-card shadow-card">
          {jobs.map((job) => {
            const live = liveLine(job);
            return (
              <li key={job.id} className="group relative flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-[#fbfbfb] sm:px-5">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line bg-bg text-muted">
                  {job.source.kind === "upload" ? <FileAudio className="h-[18px] w-[18px]" /> : <Link2 className="h-[18px] w-[18px]" />}
                </span>
                <div className="min-w-0 flex-1">
                  <Link href={`/jobs/${job.id}`} className="block truncate font-medium after:absolute after:inset-0" dir="auto">
                    {jobTitle(job)}
                  </Link>
                  <span className="mt-1 block sm:hidden">
                    <StatusBadge status={job.status} />
                  </span>
                  {live ? (
                    <div className="mt-1.5 flex max-w-sm items-center gap-3">
                      <ProgressBar value={live.value} max={live.max} className="max-w-36" />
                      <span className="truncate text-xs text-muted">{live.text}</span>
                    </div>
                  ) : (
                    <p className="mt-0.5 flex flex-wrap gap-x-2 text-[13px] text-muted">
                      <span>{new Date(job.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span>
                      <span className="text-subtle">·</span>
                      <span>{formatDuration(job.durationSec)}</span>
                    </p>
                  )}
                </div>
                <span className="hidden sm:block">
                  <StatusBadge status={job.status} />
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="relative z-10 !px-2 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 sm:opacity-0"
                  onClick={() => remove(job)}
                  aria-label={`Delete ${jobTitle(job)}`}
                  title="Delete job"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
                <ChevronRight className="h-4 w-4 shrink-0 text-subtle transition-transform group-hover:translate-x-0.5" />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function EmptyState() {
  const steps = [
    { n: "1", t: "Add a video", d: "Paste a link or upload a file — 3–5 hour talks are fine." },
    { n: "2", t: "We do the work", d: "Audio is transcribed in Urdu & English and summarized." },
    { n: "3", t: "Read, search, ask", d: "Clickable timestamps, a summary and a chat about the talk." },
  ];
  return (
    <div className="animate-fade-in mx-auto max-w-3xl space-y-10 py-6 text-center">
      <div className="space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Turn long videos into notes</h1>
        <p className="mx-auto max-w-xl text-[15px] text-muted">
          A transcript with clickable timestamps, a plain-English summary, and a chat that answers only from the video.
        </p>
      </div>

      <div className="stagger grid gap-4 text-left sm:grid-cols-2">
        {[
          { href: "/new?mode=link", Icon: Link2, t: "Paste a link", d: "A post or page with a video: YouTube, Loom, Skool, Instagram…" },
          { href: "/new?mode=upload", Icon: Upload, t: "Upload a file", d: "Any video or audio file, even several GB" },
        ].map(({ href, Icon, t, d }) => (
          <Link
            key={href}
            href={href}
            className="group rounded-2xl border border-line bg-card p-5 shadow-card transition-all hover:-translate-y-0.5 hover:border-line-strong hover:shadow-pop"
          >
            <span className="mb-4 grid h-10 w-10 place-items-center rounded-xl bg-accent-soft text-accent">
              <Icon className="h-5 w-5" />
            </span>
            <span className="flex items-center gap-1 font-semibold">
              {t} <ChevronRight className="h-4 w-4 text-subtle transition-transform group-hover:translate-x-0.5" />
            </span>
            <span className="mt-1 block text-sm text-muted">{d}</span>
          </Link>
        ))}
      </div>

      <ol className="grid gap-6 text-left sm:grid-cols-3">
        {steps.map((s) => (
          <li key={s.n} className="flex gap-3">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-line bg-card text-xs font-semibold text-muted">
              {s.n}
            </span>
            <span>
              <span className="block text-sm font-medium">{s.t}</span>
              <span className="block text-[13px] text-muted">{s.d}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
