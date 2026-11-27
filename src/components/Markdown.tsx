"use client";

import { useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import { parseTimestamp } from "@/lib/time";

/**
 * Split markdown into protected parts (code and math, left untouched) and normal text.
 * Order matters: fenced code, inline code, display math, then inline math.
 */
const PROTECTED_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`|\$\$[\s\S]+?\$\$)/g;

/** Turn "[HH:MM:SS]" into "[HH:MM:SS](#t=seconds)" links (skipping ones that are already links). */
function linkifyTimestamps(text: string): string {
  return text.replace(/\[(\d{1,2}:\d{2}(?::\d{2})?)\](?!\()/g, (whole, ts: string) => {
    const sec = parseTimestamp(ts);
    return sec === null ? whole : `[${ts}](#t=${sec})`;
  });
}

/**
 * Bring every math notation LLMs use into the `$$…$$` form remark-math understands:
 *  - \[ … \]  and  \( … \)  (LaTeX style)
 *  - $…$ when the inside clearly is LaTeX (\frac, x^2, a_b) — plain "$49 or $97" stays text.
 */
function normalizeMath(text: string): string {
  return text
    .replace(/\\\[([\s\S]+?)\\\]/g, (_m, body: string) => `\n$$\n${body.trim()}\n$$\n`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, body: string) => `$$${body.trim()}$$`)
    .replace(/(^|[^$\\])\$(?!\s)([^$\n]*?[\\^_{}][^$\n]*?)(?<!\s)\$(?!\$|\d)/g, (_m, pre: string, body: string) => `${pre}$$${body}$$`)
    // Formulas written inside a sentence would get tiny "inline" fractions; draw them full size.
    .replace(/\$\$([^\n$]+?)\$\$/g, (whole, body: string) =>
      /\\(d?frac|sum|int|prod)\b/.test(body) && !body.includes("\\displaystyle") ? `$$\\displaystyle ${body}$$` : whole,
    );
}

function prepare(md: string): string {
  const math = normalizeMath(md);
  return math
    .split(PROTECTED_RE)
    .map((part, i) => (i % 2 === 1 ? part : linkifyTimestamps(part)))
    .join("");
}

export function isMostlyArabicScript(text: string): boolean {
  const arabic = (text.match(/[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return arabic > latin;
}

function textOf(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "object" && "props" in node) {
    return textOf((node as { props: { children?: ReactNode } }).props.children);
  }
  return "";
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="group relative" dir="ltr">
      <button
        type="button"
        onClick={async () => {
          await navigator.clipboard.writeText(textOf(children).replace(/\n$/, ""));
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
        className="absolute right-2 top-2 rounded-md border border-line bg-card px-2 py-0.5 text-[11px] font-medium text-muted opacity-0 shadow-xs transition hover:text-ink group-hover:opacity-100"
      >
        {copied ? "Copied" : "Copy"}
      </button>
      <pre>{children}</pre>
    </div>
  );
}

export function Markdown({ text, onTimestamp }: { text: string; onTimestamp?: (sec: number) => void }) {
  const rtl = isMostlyArabicScript(text);
  return (
    <div className={`md ${rtl ? "urdu" : ""}`} dir={rtl ? "rtl" : "ltr"}>
      <ReactMarkdown
        // Single-dollar math is off so prices ("$49 and $97") never turn into formulas;
        // real formulas are normalised to $$…$$ above.
        remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: false }]]}
        rehypePlugins={[
          [rehypeKatex, { strict: "ignore", throwOnError: false, output: "htmlAndMathml" }],
          [rehypeHighlight, { detect: true, ignoreMissing: true }],
        ]}
        components={{
          a: ({ href, children }) => {
            const m = /^#t=(\d+)$/.exec(href ?? "");
            if (m && onTimestamp) {
              return (
                <button
                  type="button"
                  dir="ltr"
                  onClick={() => onTimestamp(Number(m[1]))}
                  className="mx-0.5 inline-flex items-center rounded-md bg-accent-soft px-1.5 py-px align-baseline font-mono text-[0.78em] font-medium leading-snug text-accent transition-colors hover:bg-accent hover:text-white"
                  title="Jump to this moment in the transcript"
                >
                  {children}
                </button>
              );
            }
            if (m) return <span className="font-mono text-[0.85em] text-muted">[{children}]</span>;
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          table: ({ children }) => (
            <div className="md-table" dir="auto">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {prepare(text)}
      </ReactMarkdown>
    </div>
  );
}
