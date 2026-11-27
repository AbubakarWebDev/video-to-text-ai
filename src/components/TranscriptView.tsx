"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink, Play, Search } from "lucide-react";
import { Button, Segmented, inputClass } from "./ui";
import { isMostlyArabicScript } from "./Markdown";
import { formatTimestamp, parseTimestamp } from "@/lib/time";
import type { ChunkInfo } from "@/lib/types";

interface Para {
  start: number;
  text: string;
  rtl: boolean;
}

function parseTranscript(md: string): Para[] {
  const sep = md.indexOf("\n---\n");
  const body = sep >= 0 ? md.slice(sep + 5) : md;
  const out: Para[] = [];
  for (const raw of body.split(/\n\s*\n/)) {
    const p = raw.trim();
    if (!p) continue;
    const m = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*/.exec(p);
    const start = m ? (parseTimestamp(m[1]) ?? 0) : (out[out.length - 1]?.start ?? 0);
    const text = m ? p.slice(m[0].length) : p;
    out.push({ start, text, rtl: isMostlyArabicScript(text) });
  }
  return out;
}

/** 1:1 character folding so Arabic/Urdu letter variants match each other (lengths stay equal). */
function fold(s: string): string {
  return s.toLowerCase().replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/ه/g, "ہ");
}

function findAll(haystack: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  let i = haystack.indexOf(needle);
  while (i >= 0) {
    out.push(i);
    i = haystack.indexOf(needle, i + needle.length);
  }
  return out;
}

function youtubeAt(url: string | null, sec: number): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    let id: string | null = null;
    if (u.hostname.endsWith("youtu.be")) id = u.pathname.slice(1);
    else if (u.hostname.includes("youtube.com")) id = u.searchParams.get("v") ?? u.pathname.split("/").pop() ?? null;
    return id ? `https://www.youtube.com/watch?v=${id}&t=${Math.floor(sec)}s` : null;
  } catch {
    return null;
  }
}

const Paragraph = memo(function Paragraph({
  para,
  index,
  active,
  flash,
  query,
  firstMatch,
  currentMatch,
  onPlay,
}: {
  para: Para;
  index: number;
  active: boolean;
  flash: boolean;
  query: string;
  firstMatch: number;
  currentMatch: number;
  onPlay: (sec: number) => void;
}) {
  let content: React.ReactNode = para.text;
  if (query) {
    const hits = findAll(fold(para.text), query);
    if (hits.length) {
      const parts: React.ReactNode[] = [];
      let last = 0;
      hits.forEach((h, k) => {
        const g = firstMatch + k;
        parts.push(para.text.slice(last, h));
        parts.push(
          <mark key={k} id={`match-${g}`} className={g === currentMatch ? "current" : ""}>
            {para.text.slice(h, h + query.length)}
          </mark>,
        );
        last = h + query.length;
      });
      parts.push(para.text.slice(last));
      content = parts;
    }
  }
  return (
    <div
      id={`para-${index}`}
      dir={para.rtl ? "rtl" : "ltr"}
      className={`group/para flex gap-4 rounded-xl px-3 py-2.5 transition-colors duration-300 ${
        flash ? "bg-accent-soft ring-1 ring-accent/30" : active ? "bg-accent-soft/70" : "hover:bg-hover/70"
      }`}
    >
      <button
        type="button"
        dir="ltr"
        onClick={() => onPlay(para.start)}
        className={`mt-1.5 inline-flex h-fit shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11.5px] tabular-nums transition-colors ${
          active ? "bg-accent text-white" : "bg-hover text-muted hover:bg-accent hover:text-white"
        }`}
        title="Play from here"
      >
        <Play className="h-2.5 w-2.5 fill-current opacity-0 transition-opacity group-hover/para:opacity-100" />
        {formatTimestamp(para.start)}
      </button>
      <p className={`min-w-0 flex-1 whitespace-pre-wrap text-[15px] ${para.rtl ? "urdu" : "leading-relaxed"}`}>{content}</p>
    </div>
  );
});

export function TranscriptView({
  jobId,
  original,
  english,
  chunks,
  sourceUrl,
  videoUrl,
  jump,
}: {
  jobId: string;
  original: string;
  english: string | null;
  chunks: ChunkInfo[];
  sourceUrl: string | null;
  /** When the full video was downloaded, play it instead of the audio chunks. */
  videoUrl: string | null;
  jump: { t: number; n: number } | null;
}) {
  const [lang, setLang] = useState<"orig" | "en">("orig");
  const paras = useMemo(() => parseTranscript(lang === "en" && english ? english : original), [lang, english, original]);

  // ---- search ----
  const [rawQuery, setRawQuery] = useState("");
  const query = fold(rawQuery.trim());
  const matchStarts = useMemo(() => {
    const starts: number[] = [];
    let total = 0;
    for (const p of paras) {
      starts.push(total);
      if (query) total += findAll(fold(p.text), query).length;
    }
    return { starts, total };
  }, [paras, query]);
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    if (!query || matchStarts.total === 0) return;
    document.getElementById(`match-${current}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [current, query, matchStarts.total]);
  const step = (d: number) =>
    matchStarts.total && setCurrent((c) => (c + d + matchStarts.total) % matchStarts.total);

  // ---- audio player (plays the 32 kbps chunks, so it works for any source) ----
  const audio = useRef<HTMLAudioElement>(null);
  const [chunkIdx, setChunkIdx] = useState(0);
  const pendingSeek = useRef<number | null>(null);
  const [nowSec, setNowSec] = useState<number | null>(null);
  const [flashDoneFor, setFlashDoneFor] = useState<number | null>(null);

  const video = useRef<HTMLVideoElement>(null);

  function playAt(sec: number) {
    if (videoUrl && video.current) {
      video.current.currentTime = sec;
      void video.current.play().catch(() => undefined);
      setNowSec(sec);
      return;
    }
    if (!chunks.length) return;
    let idx = 0;
    for (let i = 0; i < chunks.length; i++) if (chunks[i].start <= sec + 0.01) idx = i;
    const local = Math.max(0, sec - chunks[idx].start);
    const a = audio.current;
    if (idx !== chunkIdx || !a) {
      pendingSeek.current = local;
      setChunkIdx(idx);
    } else {
      a.currentTime = local;
      void a.play().catch(() => undefined);
    }
    setNowSec(sec);
  }

  // Stable callback for the memoised paragraphs (so the long list doesn't re-render on every tick).
  const playRef = useRef(playAt);
  useEffect(() => {
    playRef.current = playAt;
  });
  const onPlay = useCallback((sec: number) => playRef.current(sec), []);

  const activeIdx = useMemo(() => {
    if (nowSec === null) return -1;
    let idx = -1;
    for (let i = 0; i < paras.length; i++) if (paras[i].start <= nowSec + 0.5) idx = i;
    return idx;
  }, [nowSec, paras]);

  // Jump requests from the Summary/Chat tabs: scroll there, briefly outline it, and play.
  const jumpIdx = useMemo(() => {
    if (!jump) return null;
    let idx = 0;
    for (let i = 0; i < paras.length; i++) if (paras[i].start <= jump.t + 0.5) idx = i;
    return idx;
  }, [jump, paras]);
  const flashIdx = jump && flashDoneFor !== jump.n ? jumpIdx : null;
  useEffect(() => {
    if (!jump || jumpIdx === null) return;
    document.getElementById(`para-${jumpIdx}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    playRef.current(jump.t);
    const t = setTimeout(() => setFlashDoneFor(jump.n), 2500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.n]);

  const yt = youtubeAt(sourceUrl, nowSec ?? 0);

  const timeChip = (
    <span className="rounded-md bg-hover px-2 py-1 font-mono text-xs tabular-nums text-muted">
      {formatTimestamp(nowSec ?? (videoUrl ? 0 : (chunks[chunkIdx]?.start ?? 0)))}
    </span>
  );
  const ytLink = yt ? (
    <a href={yt} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink">
      Open on YouTube <ExternalLink className="h-3 w-3" />
    </a>
  ) : null;

  return (
    <div className="space-y-4">
      <div className="sticky top-16 z-10 -mx-5 -mt-5 space-y-3 border-b border-line bg-card/95 px-5 py-3 backdrop-blur sm:-mx-7 sm:-mt-7 sm:px-7">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
            <input
              className={`${inputClass} pl-9`}
              placeholder="Search the transcript — Urdu or English"
              value={rawQuery}
              onChange={(e) => {
                setRawQuery(e.target.value);
                setCurrent(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
              }}
              dir="auto"
              aria-label="Search the transcript"
            />
          </div>
          {query ? (
            <div className="flex items-center gap-1">
              <span className="px-1 text-xs tabular-nums text-muted">
                {matchStarts.total ? `${current + 1} of ${matchStarts.total}` : "No matches"}
              </span>
              <Button size="sm" className="!px-2" onClick={() => step(-1)} disabled={!matchStarts.total} aria-label="Previous match">
                <ChevronUp className="h-4 w-4" />
              </Button>
              <Button size="sm" className="!px-2" onClick={() => step(1)} disabled={!matchStarts.total} aria-label="Next match">
                <ChevronDown className="h-4 w-4" />
              </Button>
            </div>
          ) : null}
          {english ? (
            <Segmented<"orig" | "en">
              size="sm"
              options={[
                { id: "orig", label: "Original" },
                { id: "en", label: "English" },
              ]}
              value={lang}
              onChange={(l) => {
                setLang(l);
                setCurrent(0);
              }}
            />
          ) : null}
        </div>
        {!videoUrl && chunks.length ? (
          <div className="flex flex-wrap items-center gap-3">
            <audio
              ref={audio}
              controls
              preload="none"
              className="h-9 min-w-[260px] flex-1"
              src={`/api/jobs/${jobId}/audio/${chunkIdx}`}
              onLoadedMetadata={(e) => {
                if (pendingSeek.current !== null) {
                  e.currentTarget.currentTime = pendingSeek.current;
                  pendingSeek.current = null;
                  void e.currentTarget.play().catch(() => undefined);
                }
              }}
              onTimeUpdate={(e) => setNowSec((chunks[chunkIdx]?.start ?? 0) + e.currentTarget.currentTime)}
              onEnded={() => {
                if (chunkIdx < chunks.length - 1) {
                  pendingSeek.current = 0;
                  setChunkIdx(chunkIdx + 1);
                }
              }}
            />
            {timeChip}
            {ytLink}
          </div>
        ) : null}
        <p className="text-xs text-muted">Click any timestamp to play from that moment.</p>
      </div>

      {videoUrl ? (
        <div className="mx-auto flex max-w-3xl flex-wrap items-end gap-3">
          <video
            ref={video}
            controls
            preload="metadata"
            src={videoUrl}
            className="aspect-video w-full max-w-xl rounded-xl bg-black shadow-card"
            onTimeUpdate={(e) => setNowSec(e.currentTarget.currentTime)}
          />
          <div className="flex items-center gap-3">
            {timeChip}
            {ytLink}
          </div>
        </div>
      ) : null}

      <div className="mx-auto max-w-3xl space-y-0.5">
        {paras.map((p, i) => (
          <Paragraph
            key={`${lang}-${i}`}
            para={p}
            index={i}
            active={i === activeIdx}
            flash={i === flashIdx}
            query={query}
            firstMatch={matchStarts.starts[i] ?? 0}
            currentMatch={current}
            onPlay={onPlay}
          />
        ))}
      </div>
    </div>
  );
}
