"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, FileVideo, KeyRound, Link2, Upload, X } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardHeader,
  Disclosure,
  Field,
  ProgressBar,
  Segmented,
  Spinner,
  Switch,
  apiFetch,
  inputClass,
} from "./ui";
import { BROWSERS, type BrowserName, type BrowserProfile } from "@/lib/types";
import { MAX_COOKIES_BYTES, UPLOAD_EXTENSIONS, fileExtension, looksLikeCookiesTxt, validateUrl } from "@/lib/validate";

type Mode = "link" | "upload";

const BROWSER_LABELS: Record<BrowserName, string> = {
  none: "None",
  chrome: "Chrome",
  edge: "Edge",
  firefox: "Firefox",
  brave: "Brave",
};

function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** PUT the raw file with XMLHttpRequest so we get upload progress events. */
function uploadFile(url: string, file: File, onProgress: (sent: number) => void, xhrRef: { current: XMLHttpRequest | null }) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => onProgress(e.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let msg = `Upload failed (${xhr.status})`;
      try {
        msg = (JSON.parse(xhr.responseText) as { error?: string }).error ?? msg;
      } catch {
        /* keep default */
      }
      reject(new Error(msg));
    };
    xhr.onerror = () => reject(new Error("Upload failed — the connection was interrupted."));
    xhr.onabort = () => reject(new Error("Upload cancelled."));
    xhr.send(file);
  });
}

export function NewJobForm({ initialMode = "link" }: { initialMode?: Mode }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [url, setUrl] = useState("");
  const [referer, setReferer] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [browser, setBrowser] = useState<BrowserName>("none");
  // Chrome/Edge/Brave profiles: each has its own logins, so ask which one to use.
  const [profiles, setProfiles] = useState<{ browser: BrowserName; list: BrowserProfile[] } | null>(null);
  const [profile, setProfile] = useState("");
  const [cookies, setCookies] = useState<{ name: string; text: string } | null>(null);
  const [title, setTitle] = useState("");
  const [translate, setTranslate] = useState(false);
  const [fullVideo, setFullVideo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);

  useEffect(() => {
    if (browser === "none" || browser === "firefox") return;
    let live = true;
    apiFetch<{ profiles: BrowserProfile[] }>(`/api/browser-profiles?browser=${browser}`).then(
      (r) => {
        if (!live) return;
        setProfiles({ browser, list: r.profiles });
        setProfile(r.profiles.find((p) => p.lastUsed)?.id ?? r.profiles[0]?.id ?? "");
      },
      () => live && setProfiles({ browser, list: [] }),
    );
    return () => {
      live = false;
    };
  }, [browser]);
  const profileList = profiles?.browser === browser ? profiles.list : [];

  function pickFile(f: File | undefined | null) {
    if (!f) return;
    const ext = fileExtension(f.name);
    if (!(UPLOAD_EXTENSIONS as readonly string[]).includes(ext)) {
      setError(`“.${ext}” isn't a supported video/audio type.`);
      return;
    }
    setError(null);
    setFile(f);
  }

  async function pickCookies(f: File | undefined | null) {
    if (!f) return;
    if (f.size > MAX_COOKIES_BYTES) return setError("cookies.txt is too large (max 1 MB).");
    const text = await f.text();
    if (!looksLikeCookiesTxt(text)) return setError("That file doesn't look like a cookies.txt (Netscape format).");
    setError(null);
    setCookies({ name: f.name, text });
  }

  async function start(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === "link") {
      const v = validateUrl(url);
      if (!v.ok) return setError(v.error);
    } else if (!file) {
      return setError("Choose a video or audio file first.");
    }

    setBusy(true);
    try {
      const source =
        mode === "link" ? { kind: "link", url: url.trim() } : { kind: "upload", fileName: file!.name, size: file!.size };
      const { id } = await apiFetch<{ id: string }>("/api/jobs", {
        method: "POST",
        body: JSON.stringify({
          title,
          translate,
          source,
          cookiesBrowser: mode === "link" ? browser : "none",
          cookiesProfile: mode === "link" && !cookies && profileList.length ? profile : null,
          cookiesTxt: mode === "link" ? (cookies?.text ?? null) : null,
          referer: mode === "link" ? referer.trim() : "",
          fullVideo: mode === "link" && fullVideo,
        }),
      });
      if (mode === "upload") {
        setSent(0);
        try {
          await uploadFile(`/api/jobs/${id}/upload`, file!, setSent, xhrRef);
        } catch (err) {
          setError(`${(err as Error).message} You can delete the unfinished job from the Jobs list.`);
          setBusy(false);
          setSent(null);
          return;
        }
      }
      router.push(`/jobs/${id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
      setSent(null);
    }
  }

  const loginOn = browser !== "none" || Boolean(cookies) || Boolean(referer.trim());
  const ready = mode === "link" ? url.trim().length > 0 : Boolean(file);

  return (
    <form onSubmit={start} className="stagger space-y-5">
      <Card>
        <CardHeader title="Choose your video" description="Paste a link, or upload a file from this computer." />
        <div className="space-y-4 p-5">
          <Segmented<Mode>
            options={[
              { id: "link", label: <><Link2 className="h-4 w-4" /> Link</> },
              { id: "upload", label: <><Upload className="h-4 w-4" /> Upload file</> },
            ]}
            value={mode}
            onChange={(m) => {
              setMode(m);
              setError(null);
            }}
          />

          {mode === "link" ? (
            <div key="link" className="animate-fade-in space-y-3">
              <div className="relative">
                <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
                <input
                  className={`${inputClass} !h-11 pl-9`}
                  type="url"
                  inputMode="url"
                  autoFocus
                  placeholder="Paste the link of the post or page with the video"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  spellCheck={false}
                  aria-label="Video link"
                />
              </div>
              <p className="text-xs leading-relaxed text-muted">
                Copy the link from the address bar and paste it here: a YouTube, Loom, Vimeo, Instagram, TikTok or Facebook
                post, a Skool classroom lesson, or most other pages with a video on them. The app finds the video itself.
                If the page needs a login (like a Skool classroom), open <b className="font-medium text-ink">Private or restricted video?</b> below.
              </p>
              <details className="group text-sm">
                <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-accent hover:underline">
                  The video still isn&apos;t found?
                </summary>
                <div className="mt-2 space-y-2 rounded-xl bg-bg p-4 text-[13px] text-muted">
                  <p>
                    Videos protected with DRM (Netflix, Udemy, some course sites) can&apos;t be downloaded. If you have the
                    file, use <b className="font-medium text-ink">Upload file</b> instead.
                  </p>
                  <p>
                    Advanced: you can also paste the video&apos;s stream link (it ends in{" "}
                    <span className="font-mono text-[12px]">.m3u8</span>). Open DevTools (
                    <kbd className="rounded border border-line bg-card px-1 font-mono text-[11px]">F12</kbd>) →{" "}
                    <b className="font-medium text-ink">Network</b>, filter <span className="font-mono text-[12px]">m3u8</span>,
                    play the video, then right-click the first request → <b className="font-medium text-ink">Copy URL</b>.
                    These links expire after a few hours.
                  </p>
                </div>
              </details>
            </div>
          ) : (
            <div key="upload" className="animate-fade-in">
              <input
                ref={fileInput}
                type="file"
                className="hidden"
                accept={UPLOAD_EXTENSIONS.map((e) => `.${e}`).join(",")}
                onChange={(e) => pickFile(e.target.files?.[0])}
              />
              {file ? (
                <div className="flex items-center gap-3 rounded-xl border border-line bg-bg p-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
                    <FileVideo className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium" dir="auto">{file.name}</span>
                    <span className="block text-xs text-muted">{formatBytes(file.size)}</span>
                  </span>
                  {sent === null ? (
                    <>
                      <Button type="button" size="sm" onClick={() => fileInput.current?.click()}>
                        Change
                      </Button>
                      <Button type="button" size="sm" variant="ghost" className="!px-2" onClick={() => setFile(null)} aria-label="Remove file">
                        <X className="h-4 w-4" />
                      </Button>
                    </>
                  ) : null}
                </div>
              ) : (
                <div
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") fileInput.current?.click();
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragging(false);
                    pickFile(e.dataTransfer.files[0]);
                  }}
                  onClick={() => fileInput.current?.click()}
                  className={`flex cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors ${
                    dragging ? "border-accent bg-accent-soft" : "border-line-strong bg-bg hover:border-accent/60 hover:bg-accent-soft/40"
                  }`}
                >
                  <span className={`grid h-12 w-12 place-items-center rounded-full bg-card text-accent shadow-card transition-transform ${dragging ? "scale-110" : ""}`}>
                    <Upload className="h-5 w-5" />
                  </span>
                  <span>
                    <span className="block font-medium">
                      Drop a video or audio file here, or <span className="text-accent">browse</span>
                    </span>
                    <span className="mt-1 block text-xs text-muted">MP4, MKV, MOV, MP3, M4A, WAV… · large files (several GB) are fine</span>
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader title="Options" description="All optional — the defaults work well." />
        <div className="space-y-4 p-5">
          <Field label="Title" hint="Leave empty to use the video's own title.">
            <input className={inputClass} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} dir="auto" placeholder="e.g. Offers masterclass" />
          </Field>
          <div className="divide-y divide-line rounded-xl border border-line px-4">
            <div className="py-3">
              <Switch
                checked={translate}
                onChange={setTranslate}
                label="Translate the transcript to English"
                description="Adds an English version next to the original. Uses more of your Gemini quota."
              />
            </div>
            {mode === "link" ? (
              <div className="py-3">
                <Switch
                  checked={fullVideo}
                  onChange={setFullVideo}
                  label="Also download the full video"
                  description="To watch it in the app (up to 1080p). Much bigger download; transcription doesn't wait for it."
                />
              </div>
            ) : null}
          </div>
        </div>
      </Card>

      {mode === "link" ? (
        <Disclosure
          icon={<KeyRound className="h-4 w-4" />}
          title="Private or restricted video?"
          description="Only needed if the video page needs a login (e.g. a Skool classroom or a private post)."
          badge={loginOn ? <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">On</span> : null}
          defaultOpen={loginOn}
        >
          <Field
            label="Use the login from my browser"
            hint="Firefox works best. On Windows, Chrome and Edge often block this (encrypted, locked cookie files)."
          >
            <select className={inputClass} value={browser} onChange={(e) => setBrowser(e.target.value as BrowserName)} disabled={Boolean(cookies)}>
              {BROWSERS.map((b) => (
                <option key={b} value={b}>
                  {b === "none" ? "Don't use a browser login" : BROWSER_LABELS[b]}
                  {b === "firefox" ? " (recommended)" : ""}
                </option>
              ))}
            </select>
          </Field>
          {profileList.length > 1 && !cookies ? (
            <Field label={`${BROWSER_LABELS[browser]} profile`} hint="Pick the profile where you're logged in to the site (e.g. Skool).">
              <select className={inputClass} value={profile} onChange={(e) => setProfile(e.target.value)}>
                {profileList.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.account ? ` (${p.account})` : ""}
                    {p.lastUsed ? " · last used" : ""}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <Field
            label="Or upload a cookies.txt"
            hint="Export it with the “Get cookies.txt LOCALLY” extension while logged in. Takes priority over the browser option, and is deleted when the job finishes."
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="file"
                accept=".txt,text/plain"
                className="text-sm text-muted file:mr-3 file:h-9 file:cursor-pointer file:rounded-lg file:border file:border-line file:bg-card file:px-3 file:text-sm file:font-medium file:text-ink hover:file:bg-hover"
                onChange={(e) => pickCookies(e.target.files?.[0])}
              />
              {cookies ? (
                <Button type="button" size="sm" variant="ghost" onClick={() => setCookies(null)}>
                  <X className="h-3.5 w-3.5" /> Remove {cookies.name}
                </Button>
              ) : null}
            </div>
          </Field>
          <Field label="Page where the video plays" hint="Only for a pasted .m3u8 stream link that the server refuses (403). Not needed when you paste the page's own link.">
            <input
              className={inputClass}
              type="url"
              inputMode="url"
              placeholder="https://www.skool.com/your-community/classroom/…"
              value={referer}
              onChange={(e) => setReferer(e.target.value)}
              spellCheck={false}
            />
          </Field>
        </Disclosure>
      ) : null}

      {error ? <Alert>{error}</Alert> : null}

      {sent !== null && file ? (
        <div className="animate-fade-in space-y-2 rounded-xl border border-line bg-card p-4">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">Uploading…</span>
            <span className="tabular-nums text-muted">
              {formatBytes(sent)} / {formatBytes(file.size)}
            </span>
          </div>
          <ProgressBar value={sent} max={file.size} />
          <p className="text-xs text-muted">Keep this page open until the upload finishes.</p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Button type="submit" variant="primary" size="lg" disabled={busy || !ready}>
          {busy ? <Spinner /> : null}
          {busy ? (sent !== null ? "Uploading" : "Starting") : "Start transcription"}
          {!busy ? <ArrowRight className="h-4 w-4" /> : null}
        </Button>
        {sent !== null ? (
          <Button type="button" variant="danger" size="lg" onClick={() => xhrRef.current?.abort()}>
            Cancel upload
          </Button>
        ) : (
          <span className="text-xs text-muted">You&apos;ll see live progress on the next page.</span>
        )}
      </div>
    </form>
  );
}
