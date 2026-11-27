"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, History, Pencil, Trash2, X } from "lucide-react";
import { Button, Spinner } from "./ui";
import type { ChatSummary } from "@/lib/types";

function when(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** Messages are stored as question + answer pairs. */
function questions(c: ChatSummary): string {
  const n = Math.ceil(c.messageCount / 2);
  return `${n} question${n === 1 ? "" : "s"}`;
}

/**
 * "Chats ▾": the saved conversations for this video. Click one to open it; rename or delete it
 * from its row. Closes on outside click or Escape (Escape cancels a rename first).
 */
export function ChatHistory({
  chats,
  currentId,
  disabled,
  onOpen,
  onRename,
  onDelete,
}: {
  chats: ChatSummary[] | null;
  currentId: string | null;
  disabled: boolean;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => Promise<void>;
  onDelete: (chat: ChatSummary) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (editing) setEditing(null);
      else setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, editing]);

  function startRename(c: ChatSummary) {
    setEditing(c.id);
    setDraft(c.title);
    setError(null);
  }

  async function saveRename(c: ChatSummary) {
    const title = draft.replace(/\s+/g, " ").trim();
    if (!title || title === c.title) return setEditing(null);
    setSaving(true);
    try {
      await onRename(c.id, title);
      setEditing(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const count = chats?.length ?? 0;

  return (
    <div ref={root} className="relative">
      <Button
        size="sm"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled || chats === null}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <History className="h-3.5 w-3.5" />
        Chats
        {count ? <span className="rounded-full bg-hover px-1.5 text-[11px] tabular-nums text-muted">{count}</span> : null}
        <ChevronDown className={`h-3.5 w-3.5 text-subtle transition-transform ${open ? "rotate-180" : ""}`} />
      </Button>

      {open ? (
        <div
          role="dialog"
          aria-label="Saved chats"
          className="animate-fade-in absolute left-0 z-30 mt-1.5 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-line bg-card p-1 shadow-pop"
        >
          {count === 0 ? (
            <p className="px-3 py-4 text-center text-sm text-muted">No saved chats yet. Ask a question to start one.</p>
          ) : (
            <ul className="max-h-[min(22rem,45vh)] overflow-y-auto">
              {chats!.map((c) => {
                const current = c.id === currentId;
                return (
                  <li key={c.id} className={`group flex items-center gap-1 rounded-lg ${current ? "bg-accent-soft" : "hover:bg-hover"}`}>
                    {editing === c.id ? (
                      <form
                        className="flex min-w-0 flex-1 items-center gap-1 px-2 py-1.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void saveRename(c);
                        }}
                      >
                        <input
                          autoFocus
                          className="h-8 min-w-0 flex-1 rounded-md border border-line bg-card px-2 text-sm outline-none focus:border-accent/60"
                          value={draft}
                          maxLength={120}
                          dir="auto"
                          onChange={(e) => setDraft(e.target.value)}
                          onFocus={(e) => e.target.select()}
                          aria-label="Chat name"
                        />
                        <Button type="submit" variant="ghost" size="sm" className="!w-8 !px-0" disabled={saving} aria-label="Save name">
                          {saving ? <Spinner className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
                        </Button>
                        <Button type="button" variant="ghost" size="sm" className="!w-8 !px-0" onClick={() => setEditing(null)} aria-label="Cancel">
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="min-w-0 flex-1 px-3 py-2 text-left"
                          onClick={() => {
                            setOpen(false);
                            if (!current) onOpen(c.id);
                          }}
                          aria-current={current ? "true" : undefined}
                        >
                          <span className={`block truncate text-sm ${current ? "font-medium text-accent" : "text-ink"}`} dir="auto">
                            {c.title}
                          </span>
                          <span className="block text-[11px] text-subtle">
                            {when(c.updatedAt)} · {questions(c)}
                          </span>
                        </button>
                        <span className="flex shrink-0 gap-0.5 pr-1.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 max-sm:opacity-100">
                          <Button variant="ghost" size="sm" className="!h-7 !w-7 !px-0" onClick={() => startRename(c)} aria-label={`Rename “${c.title}”`}>
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="!h-7 !w-7 !px-0 hover:!text-danger"
                            onClick={() => void onDelete(c)}
                            aria-label={`Delete “${c.title}”`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </span>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {error ? <p className="px-3 pb-2 pt-1 text-xs text-danger">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
