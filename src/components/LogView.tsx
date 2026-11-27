"use client";

import { useEffect, useRef } from "react";
import type { LogLine } from "@/lib/types";

const COLORS: Record<LogLine["level"], string> = {
  info: "text-[#3f3f46]",
  warn: "text-amber-700",
  error: "text-red-700",
};

/** Technical activity log. Follows new lines only while you're scrolled to the bottom. */
export function LogView({ logs }: { logs: LogLine[] }) {
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [logs]);

  return (
    <div
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
      className="animate-fade-in max-h-72 overflow-y-auto rounded-xl border border-line bg-[#fafafa] p-3 font-mono text-[11.5px] leading-relaxed"
    >
      {logs.length === 0 ? <p className="text-subtle">No activity yet.</p> : null}
      {logs.map((l, i) => (
        <div key={i} className={`flex gap-3 whitespace-pre-wrap [overflow-wrap:anywhere] ${COLORS[l.level]}`}>
          <span className="shrink-0 tabular-nums text-subtle">{new Date(l.ts).toLocaleTimeString()}</span>
          <span dir="auto">{l.msg}</span>
        </div>
      ))}
    </div>
  );
}
