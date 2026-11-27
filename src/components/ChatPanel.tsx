"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, FileText, Image as ImageIcon, MessageSquarePlus, Paperclip, Sparkles, Square, X } from "lucide-react";
import { Alert, Button, Spinner, apiFetch } from "./ui";
import { Markdown, isMostlyArabicScript } from "./Markdown";
import { ChatHistory } from "./ChatHistory";
import type { ChatMessage, ChatStreamLine, ChatSummary, ChatThread, MaterialInfo } from "@/lib/types";

const ACCEPT = ".pdf,.docx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp";
const MAX_FILE_MB = 50;

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
function KindIcon({ kind }: { kind: MaterialInfo["kind"] }) {
  return kind === "image" ? <ImageIcon className="h-3.5 w-3.5" /> : <FileText className="h-3.5 w-3.5" />;
}

/** Remembers which chat was open for each video (this browser only). */
const lastChatKey = (jobId: string) => `v2t:last-chat:${jobId}`;
function readLastChat(jobId: string): string | null {
  try {
    return localStorage.getItem(lastChatKey(jobId));
  } catch {
    return null;
  }
}
function writeLastChat(jobId: string, chatId: string | null) {
  try {
    if (chatId) localStorage.setItem(lastChatKey(jobId), chatId);
    else localStorage.removeItem(lastChatKey(jobId));
  } catch {
    /* storage unavailable */
  }
}

const EXAMPLES = [
  "What are the main action steps?",
  "Which tools or resources were recommended?",
  "اس ویڈیو میں pricing کے بارے میں کیا کہا گیا؟",
];

export function ChatPanel({ jobId, onTimestamp }: { jobId: string; onTimestamp: (sec: number) => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // Saved conversations for this video, and the one on screen (null = a new chat, saved after its first answer).
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [chatId, setChatId] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [waitMsg, setWaitMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [materials, setMaterials] = useState<MaterialInfo[]>([]);
  const [uploading, setUploading] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  // Grow the question box with its content (up to ~8 lines).
  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  useEffect(() => {
    let live = true;
    // Reopen the chat used last on this video (or its most recent one).
    apiFetch<ChatSummary[]>(`/api/jobs/${jobId}/chats`).then(
      async (list) => {
        if (!live) return;
        setChats(list);
        const last = readLastChat(jobId);
        const pick = list.find((c) => c.id === last) ?? list[0];
        if (!pick) return;
        try {
          const thread = await apiFetch<ChatThread>(`/api/jobs/${jobId}/chats/${pick.id}`);
          if (!live) return;
          setChatId(thread.id);
          setMessages(thread.messages);
        } catch (e) {
          if (live) setError((e as Error).message);
        }
      },
      (e: Error) => live && setError(e.message),
    );
    apiFetch<MaterialInfo[]>(`/api/jobs/${jobId}/materials`).then(setMaterials, () => undefined);
    return () => {
      live = false;
    };
  }, [jobId]);

  const refreshChats = async () => {
    try {
      setChats(await apiFetch<ChatSummary[]>(`/api/jobs/${jobId}/chats`));
    } catch {
      /* keep the old list */
    }
  };

  async function openChat(id: string) {
    if (streaming !== null) return;
    setOpening(true);
    setError(null);
    setWaitMsg(null);
    try {
      const thread = await apiFetch<ChatThread>(`/api/jobs/${jobId}/chats/${id}`);
      setChatId(thread.id);
      setMessages(thread.messages);
      writeLastChat(jobId, thread.id);
    } catch (e) {
      setError((e as Error).message);
      void refreshChats();
    } finally {
      setOpening(false);
    }
  }

  function newChat() {
    if (streaming !== null) return;
    setChatId(null);
    setMessages([]);
    setError(null);
    setWaitMsg(null);
    writeLastChat(jobId, null);
    textarea.current?.focus();
  }

  async function renameChat(id: string, title: string) {
    const updated = await apiFetch<ChatSummary>(`/api/jobs/${jobId}/chats/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    });
    setChats((list) => list?.map((c) => (c.id === id ? updated : c)) ?? list);
  }

  async function deleteChat(chat: ChatSummary) {
    if (!confirm(`Delete the chat “${chat.title}”? This can't be undone.`)) return;
    try {
      await apiFetch(`/api/jobs/${jobId}/chats/${chat.id}`, { method: "DELETE" });
      setChats((list) => list?.filter((c) => c.id !== chat.id) ?? list);
      if (chat.id === chatId) newChat();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  /** Upload files one by one as raw bodies (streamed to disk on the server). */
  async function attach(files: FileList | File[]) {
    setError(null);
    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_MB * 1024 * 1024) {
        setError(`“${file.name}” is larger than ${MAX_FILE_MB} MB.`);
        continue;
      }
      setUploading((u) => [...u, file.name]);
      try {
        const res = await fetch(`/api/jobs/${jobId}/materials?name=${encodeURIComponent(file.name)}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: file,
        });
        const data = (await res.json()) as MaterialInfo & { error?: string };
        if (!res.ok) throw new Error(data.error ?? `Upload failed (${res.status})`);
        setMaterials((m) => [...m, data]);
      } catch (e) {
        setError(`${file.name}: ${(e as Error).message}`);
      } finally {
        setUploading((u) => u.filter((n) => n !== file.name));
      }
    }
  }

  async function detach(m: MaterialInfo) {
    try {
      await apiFetch(`/api/jobs/${jobId}/materials/${m.id}`, { method: "DELETE" });
      setMaterials((list) => list.filter((x) => x.id !== m.id));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, streaming]);

  async function send(text: string) {
    const question = text.trim();
    if (!question || streaming !== null) return;
    setError(null);
    setDraft("");
    const attachments = materials.map((m) => m.name);
    setMessages((m) => [...m, { role: "user", text: question, ts: Date.now(), ...(attachments.length ? { attachments } : {}) }]);
    setStreaming("");
    const ctrl = new AbortController();
    abort.current = ctrl;
    let answer = "";
    try {
      const res = await fetch(`/api/jobs/${jobId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: question, chatId }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Request failed (${res.status})`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) {
          if (!l.trim()) continue;
          const msg = JSON.parse(l) as ChatStreamLine;
          if (msg.type === "chat") {
            setChatId(msg.chat.id);
            writeLastChat(jobId, msg.chat.id);
          } else if (msg.type === "delta") {
            answer += msg.text;
            setWaitMsg(null);
            setStreaming(answer);
          } else if (msg.type === "wait") {
            setWaitMsg(msg.seconds > 0 ? `${msg.reason} — waiting ${msg.seconds}s before retry…` : msg.reason);
          } else if (msg.type === "error") {
            setError(msg.message);
          }
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      if (answer.trim()) {
        setMessages((m) => [...m, { role: "model", text: answer, ts: Date.now() }]);
        void refreshChats(); // a new chat appears in the list, an old one moves to the top
      }
      setStreaming(null);
      setWaitMsg(null);
      abort.current = null;
    }
  }

  const busy = streaming !== null;
  const empty = messages.length === 0 && !busy;
  const current = chats?.find((c) => c.id === chatId);
  const title = current?.title ?? (chatId && messages[0] ? messages[0].text : "New chat");

  return (
    <div
      className="relative mx-auto flex max-w-3xl flex-col gap-6"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) void attach(e.dataTransfer.files);
      }}
    >
      {dragging ? (
        <div className="animate-fade-in pointer-events-none absolute -inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-accent bg-accent-soft/90 text-sm font-medium text-accent">
          <Paperclip className="h-5 w-5" />
          Drop files to use them in this chat
        </div>
      ) : null}

      <div className="flex items-center gap-2 border-b border-line pb-3">
        <ChatHistory
          chats={chats}
          currentId={chatId}
          disabled={busy || opening}
          onOpen={(id) => void openChat(id)}
          onRename={renameChat}
          onDelete={deleteChat}
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-muted" dir="auto" title={title}>
          {opening ? <Spinner className="h-3.5 w-3.5" /> : title}
        </span>
        <Button size="sm" onClick={newChat} disabled={busy || opening || (chatId === null && messages.length === 0)}>
          <MessageSquarePlus className="h-3.5 w-3.5" /> New chat
        </Button>
      </div>

      {empty ? (
        <div className="animate-fade-in space-y-5 py-4 text-center">
          <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-accent-soft text-accent">
            <Sparkles className="h-5 w-5" />
          </span>
          <div className="space-y-1">
            <p className="text-lg font-semibold tracking-tight">Ask anything about this video</p>
            <p className="mx-auto max-w-md text-sm text-muted">
              Answers come only from the transcript — and any files you attach — with clickable timestamps. English or Urdu.
            </p>
          </div>
          <div className="stagger flex flex-wrap justify-center gap-2">
            {EXAMPLES.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => send(q)}
                dir="auto"
                className="rounded-full border border-line bg-card px-3.5 py-1.5 text-[13px] text-ink shadow-xs transition-colors hover:border-line-strong hover:bg-hover"
              >
                {q}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-6">
          {messages.map((m, i) => (
            <Bubble key={i} message={m} onTimestamp={onTimestamp} />
          ))}
          {busy ? (
            streaming ? (
              <Bubble message={{ role: "model", text: streaming, ts: 0 }} onTimestamp={onTimestamp} />
            ) : (
              <div className="flex items-center gap-3">
                <Avatar />
                <span className="flex gap-1" aria-label="Thinking">
                  {[0, 150, 300].map((d) => (
                    <span key={d} className="h-1.5 w-1.5 animate-bounce rounded-full bg-subtle" style={{ animationDelay: `${d}ms` }} />
                  ))}
                </span>
              </div>
            )
          ) : null}
          <div ref={bottom} />
        </div>
      )}

      {waitMsg ? <Alert kind="warn">{waitMsg}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}

      <form
        className="sticky bottom-4 z-10"
        onSubmit={(e) => {
          e.preventDefault();
          void send(draft);
        }}
      >
        <div className="rounded-2xl border border-line bg-card shadow-pop transition-[border-color,box-shadow] focus-within:border-accent/50 focus-within:ring-4 focus-within:ring-accent/10">
          {materials.length || uploading.length ? (
            <div className="flex flex-wrap gap-1.5 border-b border-line px-3 pb-2.5 pt-3">
              {materials.map((m) => (
                <span
                  key={m.id}
                  className="animate-fade-in inline-flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-bg py-1 pl-2 pr-1 text-xs"
                  title={`${m.name} · ${formatSize(m.size)} — sent with every question`}
                >
                  <span className="text-muted">
                    <KindIcon kind={m.kind} />
                  </span>
                  <span className="max-w-[12rem] truncate font-medium" dir="auto">{m.name}</span>
                  <span className="text-subtle">{formatSize(m.size)}</span>
                  <button
                    type="button"
                    onClick={() => detach(m)}
                    className="grid h-5 w-5 place-items-center rounded text-subtle transition-colors hover:bg-hover hover:text-ink"
                    aria-label={`Remove ${m.name}`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
              {uploading.map((n) => (
                <span key={n} className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-line-strong px-2 py-1 text-xs text-muted">
                  <Spinner className="h-3 w-3" /> {n}
                </span>
              ))}
            </div>
          ) : null}
          <div className="flex items-end gap-1.5 p-2">
            <input
              ref={fileInput}
              type="file"
              multiple
              accept={ACCEPT}
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void attach(e.target.files);
                e.target.value = "";
              }}
            />
            <Button
              type="button"
              variant="ghost"
              className="!h-9 !w-9 !px-0"
              title="Attach PDF, Word, text or image files"
              aria-label="Attach files"
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip className="h-[18px] w-[18px]" />
            </Button>
            <textarea
              ref={textarea}
              className="max-h-[200px] min-h-9 flex-1 resize-none bg-transparent px-1 py-2 text-[15px] leading-6 outline-none placeholder:text-subtle"
              rows={1}
              dir="auto"
              placeholder="Ask a question…"
              value={draft}
              maxLength={4000}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send(draft);
                }
              }}
              aria-label="Your question"
            />
            {busy ? (
              <Button type="button" variant="primary" className="!h-9 !w-9 !rounded-full !px-0" onClick={() => abort.current?.abort()} aria-label="Stop">
                <Square className="h-3.5 w-3.5 fill-current" />
              </Button>
            ) : (
              <Button type="submit" variant="accent" className="!h-9 !w-9 !rounded-full !px-0" disabled={!draft.trim()} aria-label="Send">
                <ArrowUp className="h-[18px] w-[18px]" />
              </Button>
            )}
          </div>
        </div>
        <div className="mt-2 px-1 text-[11px] text-subtle">
          Enter to send · Shift+Enter for a new line{materials.length ? " · attached files go with every question" : ""}
          {" · "}chats are saved automatically
        </div>
      </form>
    </div>
  );
}

function Avatar() {
  return (
    <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-soft text-accent">
      <Sparkles className="h-3.5 w-3.5" />
    </span>
  );
}

function Bubble({ message, onTimestamp }: { message: ChatMessage; onTimestamp: (sec: number) => void }) {
  if (message.role === "user") {
    const rtl = isMostlyArabicScript(message.text);
    return (
      <div className="animate-fade-in flex flex-col items-end gap-1">
        <div
          dir={rtl ? "rtl" : "ltr"}
          className={`max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-[#f0f0f2] px-4 py-2.5 text-[15px] ${rtl ? "urdu" : ""}`}
        >
          {message.text}
        </div>
        {message.attachments?.length ? (
          <p className="flex max-w-[85%] items-center gap-1 text-[11px] text-subtle" dir="auto">
            <Paperclip className="h-3 w-3 shrink-0" /> {message.attachments.join(", ")}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="animate-fade-in flex gap-3">
      <Avatar />
      <div className="min-w-0 flex-1 pt-0.5 text-[15px]">
        <Markdown text={message.text} onTimestamp={onTimestamp} />
      </div>
    </div>
  );
}
