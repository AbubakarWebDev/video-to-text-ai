"use client";

import { useRef, useState } from "react";
import { Check, Pencil, X } from "lucide-react";
import { Spinner, apiFetch } from "./ui";
import type { Job } from "@/lib/types";

const MAX = 200;
const HEADING = "text-2xl font-semibold tracking-tight sm:text-[28px]";

/**
 * The job title as a heading that can be renamed in place.
 * Click the title (or the pencil), type, then Enter or click away to save; Escape cancels.
 * A failed save keeps the box open with the error.
 */
export function EditableTitle({
  jobId,
  title,
  displayTitle,
  onSaved,
}: {
  jobId: string;
  /** The stored title (may be empty while the job is still fetching its name). */
  title: string;
  /** What to show: the stored title or a fallback such as the file name. */
  displayTitle: string;
  onSaved: (job: Job) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // True once this edit has ended (saved or cancelled) or while a save is in flight, so the blur that
  // can follow (input disabled or removed) doesn't save a second time.
  const done = useRef(false);

  function start() {
    done.current = false;
    setDraft(title || displayTitle);
    setError(null);
    setEditing(true);
    requestAnimationFrame(() => input.current?.select());
  }

  function stop() {
    done.current = true;
    setEditing(false);
    setError(null);
  }

  async function save() {
    if (done.current) return;
    const next = draft.trim().replace(/\s+/g, " ");
    if (!next) {
      setError("The title can't be empty.");
      input.current?.focus();
      return;
    }
    if (next === (title || displayTitle)) {
      stop();
      return;
    }
    done.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch<{ job: Job }>(`/api/jobs/${jobId}`, {
        method: "PATCH",
        body: JSON.stringify({ title: next }),
      });
      onSaved(res.job);
      setEditing(false);
      setSaving(false);
    } catch (e) {
      setSaving(false);
      setError((e as Error).message);
      done.current = false;
      requestAnimationFrame(() => input.current?.focus());
    }
  }

  if (!editing) {
    return (
      <div className="group flex min-w-0 items-start gap-1.5">
        <h1 className={`min-w-0 break-words ${HEADING}`} dir="auto">
          <button
            type="button"
            onClick={start}
            title="Rename"
            className="cursor-text rounded-md text-left decoration-line-strong decoration-dashed underline-offset-[6px] hover:underline"
          >
            {displayTitle}
          </button>
        </h1>
        <button
          type="button"
          onClick={start}
          aria-label="Rename job"
          title="Rename"
          className="mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-lg text-subtle transition-[color,background-color,opacity] hover:bg-hover hover:text-ink sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
        >
          <Pencil className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <input
          ref={input}
          value={draft}
          maxLength={MAX}
          dir="auto"
          aria-label="Job title"
          disabled={saving}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void save();
            } else if (e.key === "Escape") {
              e.preventDefault();
              stop();
            }
          }}
          onBlur={() => {
            // Clicking away from an empty box just keeps the old title.
            if (!draft.trim()) stop();
            else void save();
          }}
          className={`-mx-2 min-w-0 flex-1 rounded-lg border bg-card px-2 py-0.5 outline-none ring-4 transition-[border-color,box-shadow] disabled:opacity-70 ${HEADING} ${
            error ? "border-danger ring-danger/10" : "border-accent ring-accent/10"
          }`}
        />
        {/* onMouseDown keeps focus in the input, so clicking these doesn't trigger the blur-save first. */}
        <button
          type="button"
          aria-label="Save title"
          title="Save (Enter)"
          disabled={saving}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void save()}
          className="ml-2 grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-ink text-white transition-opacity hover:opacity-90 disabled:opacity-60"
        >
          {saving ? <Spinner className="h-4 w-4" /> : <Check className="h-4 w-4" strokeWidth={2.5} />}
        </button>
        <button
          type="button"
          aria-label="Cancel renaming"
          title="Cancel (Esc)"
          disabled={saving}
          onMouseDown={(e) => e.preventDefault()}
          onClick={stop}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <p className={`text-xs ${error ? "text-danger" : "text-muted"}`}>
        {error ?? (
          <>
            Enter to save · Esc to cancel
            {draft.length > MAX - 40 ? <span className="tabular-nums"> · {MAX - draft.length} left</span> : null}
          </>
        )}
      </p>
    </div>
  );
}
