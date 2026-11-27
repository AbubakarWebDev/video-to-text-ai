"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  MessageSquare,
  NotebookText,
  RotateCw,
  ScrollText,
  Square,
  Terminal,
} from "lucide-react";
import { Alert, Button, Card, Menu, StatusBadge, Tabs, apiFetch, buttonClass, menuItemClass } from "./ui";
import { CurrentActivity, StepTrack } from "./Stepper";
import { LogView } from "./LogView";
import { Markdown } from "./Markdown";
import { TranscriptView } from "./TranscriptView";
import { ChatPanel } from "./ChatPanel";
import { EditableTitle } from "./EditableTitle";
import { formatDuration } from "@/lib/time";
import type { Job, JobStreamEvent, LogLine } from "@/lib/types";

type Tab = "summary" | "transcript" | "chat";

async function fetchText(url: string): Promise<string | null> {
  const res = await fetch(url, { cache: "no-store" });
  return res.ok ? res.text() : null;
}

export function JobView({ id }: { id: string }) {
  const [job, setJob] = useState<Job | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [connected, setConnected] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [transcriptEn, setTranscriptEn] = useState<string | null>(null);
  const [jump, setJump] = useState<{ t: number; n: number } | null>(null);
  const [copied, setCopied] = useState(false);
  // Activity log: hidden by default, opened automatically when something goes wrong.
  const [logsOpen, setLogsOpen] = useState<boolean | null>(null);
  // Once ready, the progress card is tucked away behind "Processing details".
  const [detailsOpen, setDetailsOpen] = useState(false);

  // Live updates over Server-Sent Events. EventSource reconnects by itself; "init" resyncs.
  useEffect(() => {
    const es = new EventSource(`/api/jobs/${id}/events`);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      const ev = JSON.parse(e.data as string) as JobStreamEvent;
      if (ev.type === "init") {
        setJob(ev.job);
        setLogs(ev.logs);
      } else if (ev.type === "job") {
        setJob(ev.job);
      } else {
        setLogs((prev) => [...prev.slice(-999), ev.line]);
      }
    };
    return () => es.close();
  }, [id]);

  // Load outputs as soon as they exist (the transcript is usable before the summary is done).
  const hasT = job?.outputs.transcript ?? false;
  const hasEn = job?.outputs.transcriptEn ?? false;
  const hasS = job?.outputs.summary ?? false;
  const hasVideo = job?.outputs.video ?? false;
  const version = job?.status === "ready" ? job.updatedAt : "";
  useEffect(() => {
    if (hasT) void fetchText(`/api/jobs/${id}/files/transcript.md`).then(setTranscript);
  }, [id, hasT, version]);
  useEffect(() => {
    if (hasEn) void fetchText(`/api/jobs/${id}/files/transcript.en.md`).then(setTranscriptEn);
  }, [id, hasEn, version]);
  useEffect(() => {
    if (hasS) void fetchText(`/api/jobs/${id}/files/summary.md`).then(setSummary);
  }, [id, hasS, version]);

  if (!job) return <Loading />;

  const showLogs = detailsOpen;
  const logsVisible = logsOpen ?? job.status === "error";
  const active = job.status === "running" || job.status === "queued";
  const canResume = job.status === "error" || job.status === "cancelled" || job.status === "interrupted";
  const currentTab: Tab = tab ?? (hasS ? "summary" : "transcript");

  async function act(action: "resume" | "cancel") {
    setActionError(null);
    try {
      await apiFetch(`/api/jobs/${id}/${action}`, { method: "POST" });
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  async function copyTranscript() {
    const text = transcript ?? (await fetchText(`/api/jobs/${id}/files/transcript.md`));
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const onTimestamp = (sec: number) => {
    setTab("transcript");
    setJump({ t: sec, n: Date.now() });
  };

  const title =
    job.title ||
    (job.source.kind === "upload" ? job.source.fileName : (() => {
      try {
        return new URL(job.source.url).hostname;
      } catch {
        return "Untitled";
      }
    })());

  const sourceHost = (() => {
    if (job.source.kind === "upload") return job.source.fileName;
    try {
      return new URL(job.source.url).hostname.replace(/^www\./, "");
    } catch {
      return "link";
    }
  })();

  const downloads = [
    hasT ? { href: `/api/jobs/${id}/files/transcript.md?download=1`, label: "Transcript", file: "transcript.md" } : null,
    hasEn ? { href: `/api/jobs/${id}/files/transcript.en.md?download=1`, label: "English transcript", file: "transcript.en.md" } : null,
    hasS ? { href: `/api/jobs/${id}/files/summary.md?download=1`, label: "Summary", file: "summary.md" } : null,
    hasVideo ? { href: `/api/jobs/${id}/video?download=1`, label: "Full video", file: "video.mp4" } : null,
  ].filter((d): d is { href: string; label: string; file: string } => d !== null);

  const working = job.status === "running" || job.status === "queued" || job.status === "uploading";
  const resumeButton = canResume ? (
    <Button variant="primary" onClick={() => act("resume")}>
      <RotateCw className="h-4 w-4" /> Resume
    </Button>
  ) : null;

  return (
    <div className="space-y-6">
      {/* relative z-20: the fade-in leaves a transform, which traps the Download menu's z-index inside this
          header; lifting the whole header keeps the open menu above the cards below. */}
      <div className="animate-fade-in relative z-20 space-y-3">
        <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-muted transition-colors hover:text-ink">
          <ArrowLeft className="h-4 w-4" /> Jobs
        </Link>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div className="min-w-0 flex-1 space-y-2">
            <EditableTitle jobId={id} title={job.title} displayTitle={title} onSaved={setJob} />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-muted">
              <StatusBadge status={job.status} />
              {job.durationSec ? <span>{formatDuration(job.durationSec)}</span> : null}
              <span>{new Date(job.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
              {job.source.kind === "link" ? (
                <a href={job.source.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-ink">
                  {sourceHost} <ExternalLink className="h-3 w-3" />
                </a>
              ) : (
                <span className="max-w-[16rem] truncate">{sourceHost}</span>
              )}
              {!connected ? <span className="text-warning">Reconnecting…</span> : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {resumeButton}
            {active ? (
              <Button variant="danger" onClick={() => act("cancel")}>
                <Square className="h-3.5 w-3.5" /> Cancel
              </Button>
            ) : null}
            {hasT ? (
              <Button onClick={copyTranscript} title="Copy the whole transcript (e.g. for NotebookLM)">
                {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
                {copied ? "Copied" : "Copy transcript"}
              </Button>
            ) : null}
            {downloads.length ? (
              <Menu
                button={(open) => (
                  <span className={buttonClass("secondary", "md")}>
                    <Download className="h-4 w-4" /> Download
                    <ChevronDown className={`h-3.5 w-3.5 text-muted transition-transform ${open ? "rotate-180" : ""}`} />
                  </span>
                )}
              >
                {downloads.map((d) => (
                  <a key={d.file} href={d.href} className={menuItemClass}>
                    <Download className="h-4 w-4 text-muted" />
                    <span className="flex-1">{d.label}</span>
                    <span className="font-mono text-[11px] text-subtle">{d.file}</span>
                  </a>
                ))}
              </Menu>
            ) : null}
          </div>
        </div>
      </div>

      {job.error ? (
        <Alert kind="error" title={job.status === "error" ? "The job stopped" : undefined} action={resumeButton}>
          {job.error}
        </Alert>
      ) : job.status === "interrupted" || job.status === "cancelled" ? (
        <Alert kind="warn" title={job.status === "cancelled" ? "Cancelled" : "Paused"} action={resumeButton}>
          Press Resume to continue — everything already finished is kept.
        </Alert>
      ) : null}
      {actionError ? <Alert>{actionError}</Alert> : null}

      {job.status !== "ready" || showLogs ? (
        <Card className="space-y-5 p-5">
          <StepTrack job={job} />
          <CurrentActivity job={job} />
          <div className="flex items-center gap-3 border-t border-line pt-4">
            <Button variant="ghost" size="sm" onClick={() => setLogsOpen(!logsVisible)} aria-expanded={logsVisible}>
              <Terminal className="h-3.5 w-3.5" />
              {logsVisible ? "Hide activity log" : "Show activity log"}
            </Button>
            {working ? <span className="text-xs text-muted">You can leave this page — the job keeps running.</span> : null}
            {job.status === "ready" ? (
              <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setDetailsOpen(false)}>
                Close
              </Button>
            ) : null}
          </div>
          {logsVisible ? <LogView logs={logs} /> : null}
        </Card>
      ) : null}

      {hasT || hasS ? (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-3">
            <Tabs<Tab>
              tabs={[
                { id: "summary", label: <><NotebookText className="h-4 w-4" /> Summary</>, disabled: !hasS },
                { id: "transcript", label: <><ScrollText className="h-4 w-4" /> Transcript</>, disabled: !hasT },
                { id: "chat", label: <><MessageSquare className="h-4 w-4" /> Ask questions</>, disabled: !hasT },
              ]}
              value={currentTab}
              onChange={setTab}
            />
            {job.status === "ready" && !showLogs ? (
              <button
                type="button"
                onClick={() => setDetailsOpen(true)}
                className="ml-auto px-2 text-xs text-muted transition-colors hover:text-ink"
              >
                Processing details
              </button>
            ) : null}
          </div>
          <div key={currentTab} className="animate-fade-in p-5 sm:p-7">
            {currentTab === "summary" ? (
              summary ? (
                <div className="mx-auto max-w-3xl">
                  <Markdown text={summary.replace(/^#\s+Summary[^\n]*\n+/, "")} onTimestamp={onTimestamp} />
                </div>
              ) : (
                <Loading />
              )
            ) : null}
            {currentTab === "transcript" ? (
              transcript ? (
                <TranscriptView
                  jobId={id}
                  original={transcript}
                  english={transcriptEn}
                  chunks={job.chunks}
                  sourceUrl={job.source.kind === "link" ? job.source.url : null}
                  videoUrl={hasVideo ? `/api/jobs/${id}/video` : null}
                  jump={jump}
                />
              ) : (
                <Loading />
              )
            ) : null}
            {currentTab === "chat" ? <ChatPanel jobId={id} onTimestamp={onTimestamp} /> : null}
          </div>
        </Card>
      ) : working ? (
        <p className="text-center text-sm text-muted">Your summary, transcript and chat will appear here when they&apos;re ready.</p>
      ) : null}
    </div>
  );
}

function Loading() {
  return (
    <div className="space-y-3">
      {[92, 78, 85, 60].map((w) => (
        <div key={w} className="skeleton h-3.5" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}
