"use client";

import { Fragment, useEffect, useState } from "react";
import { Check, Clock, Film, X } from "lucide-react";
import { ProgressBar, Spinner } from "./ui";
import { formatTimestamp } from "@/lib/time";
import type { Job, StepId, StepStatus } from "@/lib/types";

const SHORT: Record<StepId, string> = {
  download: "Download",
  video: "Full video",
  audio: "Audio",
  transcribe: "Transcribe",
  translate: "Translate",
  summarize: "Summarize",
};

const NOW: Record<StepId, string> = {
  download: "Downloading the video",
  video: "Downloading the full video",
  audio: "Extracting the audio",
  transcribe: "Transcribing",
  translate: "Translating to English",
  summarize: "Writing the summary",
};

/** Steps shown in the track. The full-video download runs in parallel, so it gets its own row instead. */
function visibleSteps(job: Job): StepId[] {
  return (["download", "audio", "transcribe", "translate", "summarize"] as StepId[]).filter(
    (s) => job.steps[s] && job.steps[s] !== "skipped",
  );
}

function StepDot({ status, n }: { status: StepStatus | "ready"; n: number }) {
  const base = "grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-semibold transition-colors";
  if (status === "done" || status === "ready") {
    return (
      <span className={`${base} bg-ink text-white`}>
        <Check className="h-4 w-4" strokeWidth={2.5} />
      </span>
    );
  }
  if (status === "running") {
    return (
      <span className={`${base} bg-accent-soft text-accent ring-4 ring-accent/10`}>
        <Spinner className="h-4 w-4" />
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className={`${base} bg-danger-soft text-danger`}>
        <X className="h-4 w-4" strokeWidth={2.5} />
      </span>
    );
  }
  return <span className={`${base} border border-line bg-card text-subtle`}>{n}</span>;
}

/** Horizontal progress track: Download → Audio → Transcribe → … → Ready. */
export function StepTrack({ job }: { job: Job }) {
  const steps = visibleSteps(job);
  const items: { key: string; label: string; status: StepStatus | "ready" }[] = [
    ...steps.map((s) => ({
      key: s,
      label: s === "download" && job.source.kind === "upload" ? "Upload" : SHORT[s],
      status: job.steps[s],
    })),
    { key: "ready", label: "Ready", status: job.status === "ready" ? "ready" : "pending" },
  ];
  return (
    // pt-1 leaves room for the running dot's 4px ring: overflow-x-auto also clips vertically.
    <ol className="flex items-start overflow-x-auto pb-1 pt-1">
      {items.map((it, i) => {
        const done = it.status === "done" || it.status === "ready";
        return (
          <Fragment key={it.key}>
            <li className="flex w-14 shrink-0 flex-col items-center gap-2 text-center sm:w-20">
              <StepDot status={it.status} n={i + 1} />
              <span className={`text-xs font-medium ${it.status === "pending" ? "text-subtle" : "text-ink"}`}>{it.label}</span>
            </li>
            {i < items.length - 1 ? (
              <li aria-hidden className="mt-4 h-0.5 min-w-2 flex-1 overflow-hidden rounded-full bg-line">
                <span className={`block h-full bg-ink transition-[width] duration-500 ${done ? "w-full" : "w-0"}`} />
              </li>
            ) : null}
          </Fragment>
        );
      })}
    </ol>
  );
}

/** "Waiting 37s before retry" countdown, ticking locally. */
export function WaitNotice({ wait }: { wait: Job["wait"] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!wait) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [wait]);
  if (!wait) return null;
  const left = Math.ceil((wait.until - now) / 1000);
  return (
    <div className="animate-fade-in flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-xs text-amber-950">
      <Clock className="mt-px h-3.5 w-3.5 shrink-0 text-warning" />
      <span>
        {left > 0 ? (
          <>
            Retrying in <b className="tabular-nums">{left}s</b> — {wait.reason}
          </>
        ) : (
          "Retrying now…"
        )}
      </span>
    </div>
  );
}

/** Turn the worker's technical labels ("chunk 3 of 8 · uploading") into plain words. */
function friendlyDetail(label: string | undefined): string {
  if (!label) return "Sending audio to Gemini…";
  const rest = label.replace(/^chunk \d+ of \d+\s*·?\s*/, "");
  if (/^uploading/.test(rest)) return "Sending this part's audio to Gemini…";
  if (/done$/.test(label)) return "Previous part finished — starting the next one…";
  if (/characters/.test(rest)) return `Writing the transcript — ${rest.replace("received", "so far")}`;
  return rest || "Working…";
}

/** One clear "what's happening now" panel with a progress bar. */
export function CurrentActivity({ job }: { job: Job }) {
  const p = job.progress;
  let title: string | null = null;
  let detail: string | null = null;
  let value = 0;
  let max = 0;

  if (job.status === "queued") {
    title = "Waiting in line";
    detail = "Another job is running. This one starts automatically when it's done.";
  } else if (job.status === "uploading") {
    title = "Uploading your file";
  } else if (job.status === "running" && job.currentStep) {
    const step = job.currentStep;
    title = NOW[step];
    if (step === "download" || step === "video") {
      value = p?.current ?? 0;
      max = p ? 100 : 0;
      detail = p ? `${p.current.toFixed(0)}%${p.label ? ` · ${p.label}` : ""}` : "Connecting…";
    } else if (step === "audio") {
      value = p?.current ?? 0;
      max = p?.total ?? 0;
      detail = p ? `${formatTimestamp(p.current)} of ${formatTimestamp(p.total)}` : "Reading the file…";
    } else if (step === "transcribe" || step === "translate") {
      const total = p?.total ?? job.chunks.length;
      value = p?.current ?? 0;
      max = total;
      title = `${NOW[step]} · part ${Math.min(value + 1, total)} of ${total}`;
      detail = friendlyDetail(p?.label);
    } else {
      detail = p?.label ?? "This takes a minute for long videos.";
    }
  } else if (job.status === "running" && job.steps.video === "running") {
    title = "Transcript is ready — finishing the full video download";
  }

  const v = job.videoProgress;
  const videoRunning = job.steps.video === "running";

  if (!title && !videoRunning) return null;
  return (
    <div className="space-y-3">
      {title ? (
        <div className="space-y-2.5 rounded-xl bg-bg p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm font-semibold">{title}</p>
            {max > 0 ? <span className="text-xs tabular-nums text-muted">{Math.round((value / max) * 100)}%</span> : null}
          </div>
          <ProgressBar value={value} max={max} />
          {detail ? <p className="text-xs text-muted">{detail}</p> : null}
          <WaitNotice wait={job.wait} />
        </div>
      ) : null}
      {videoRunning && job.currentStep ? (
        <div className="flex items-center gap-3 rounded-xl border border-line px-4 py-3">
          <Film className="h-4 w-4 shrink-0 text-muted" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex justify-between gap-2 text-xs">
              <span className="font-medium">Full video download (in the background)</span>
              <span className="tabular-nums text-muted">{v ? `${v.current.toFixed(0)}%` : "starting"}</span>
            </div>
            <ProgressBar value={v?.current ?? 0} max={v ? 100 : 0} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
