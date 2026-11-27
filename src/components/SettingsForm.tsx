"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, CircleCheck, CircleX, KeyRound, Layers, Plus, SlidersHorizontal, X } from "lucide-react";
import { Alert, Button, Card, CardHeader, Field, Spinner, Switch, apiFetch, inputClass } from "./ui";
import type { PublicSettings, UsageReport } from "@/lib/types";

interface ModelCheck {
  model: string;
  ok: boolean;
  message: string;
}
const MAX_FALLBACKS = 5;

export function SettingsForm({ welcome }: { welcome: boolean }) {
  const router = useRouter();
  const [saved, setSaved] = useState<PublicSettings | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("gemini-flash-latest");
  const [fallbacks, setFallbacks] = useState<string[]>([]);
  const [suggestions, setSuggestions] = useState<{ name: string; displayName: string }[]>([]);
  const [checks, setChecks] = useState<ModelCheck[]>([]);
  const [usage, setUsage] = useState<UsageReport | null>(null);
  const [chunkMinutes, setChunkMinutes] = useState(30);
  const [keepSource, setKeepSource] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const loadUsage = useCallback(() => {
    apiFetch<UsageReport>("/api/settings/usage").then(setUsage, () => undefined);
  }, []);

  useEffect(() => {
    apiFetch<PublicSettings>("/api/settings").then((s) => {
      setSaved(s);
      setModel(s.model);
      setFallbacks(s.fallbackModels);
      if (s.configured) {
        // Suggestions for the model fields: what this key can use (no quota is spent listing them).
        apiFetch<{ name: string; displayName: string }[]>("/api/settings/models").then(setSuggestions, () => undefined);
      }
      setChunkMinutes(s.chunkMinutes);
      setKeepSource(s.keepSource);
    }, (e: Error) => setMessage({ kind: "error", text: e.message }));
    loadUsage();
  }, [loadUsage]);

  const cleanFallbacks = () => fallbacks.map((f) => f.trim()).filter(Boolean);

  async function test() {
    setBusy("test");
    setMessage(null);
    try {
      const r = await apiFetch<{ ok: boolean; message: string; models: ModelCheck[] }>("/api/settings/test", {
        method: "POST",
        body: JSON.stringify({ apiKey, model, fallbackModels: cleanFallbacks() }),
      });
      setMessage({ kind: r.ok ? "ok" : "error", text: r.message });
      setChecks(r.models);
    } catch (e) {
      setMessage({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy("save");
    setMessage(null);
    try {
      const s = await apiFetch<PublicSettings>("/api/settings", {
        method: "POST",
        body: JSON.stringify({ apiKey, model, fallbackModels: cleanFallbacks(), chunkMinutes, keepSource }),
      });
      setSaved(s);
      setFallbacks(s.fallbackModels);
      loadUsage();
      setApiKey(""); // the key now lives only on the server
      setMessage({ kind: "ok", text: "Saved." });
      if (welcome) router.push("/new");
      router.refresh();
    } catch (err) {
      setMessage({ kind: "error", text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <form onSubmit={save} className="stagger space-y-5">
      <Card>
        <CardHeader
          title={<span className="inline-flex items-center gap-2"><KeyRound className="h-4 w-4 text-muted" /> Gemini API key</span>}
          description={
            <>
              Get a free key at{" "}
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer" className="font-medium text-accent hover:underline">
                aistudio.google.com/apikey
              </a>
              . It&apos;s stored only on this PC and never sent back to the browser.
            </>
          }
          action={
            saved?.configured ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-success-soft px-2.5 py-0.5 text-xs font-medium text-success">
                <Check className="h-3 w-3" /> Key saved
              </span>
            ) : null
          }
        />
        <div className="p-5">
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            className={inputClass}
            placeholder={saved?.maskedKey ? `${saved.maskedKey} — paste a new key to replace it` : "Paste your key (starts with AIza…)"}
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            aria-label="Gemini API key"
          />
        </div>
      </Card>

      <Card>
        <CardHeader
          title={<span className="inline-flex items-center gap-2"><Layers className="h-4 w-4 text-muted" /> Models</span>}
          description="When the main model's free daily quota runs out, is overloaded or isn't available, the next one takes over."
        />
        <div className="space-y-5 p-5">
          <Field label="Main model" hint="gemini-flash-latest always points to the newest Flash model.">
            <input className={inputClass} value={model} onChange={(e) => setModel(e.target.value)} spellCheck={false} list="model-suggestions" />
          </Field>
          <div className="space-y-2">
            <span className="block text-sm font-medium">Fallback models</span>
            <span className="block text-xs text-muted">Tried in this order. Each model has its own free daily quota. “Lite” models have bigger quotas but are a little less accurate.</span>
            <div className="space-y-2 pt-1">
              {fallbacks.map((f, i) => (
                <div key={i} className="flex items-center gap-2">
                  <span className="w-5 shrink-0 text-right text-xs tabular-nums text-subtle">{i + 1}</span>
                  <input
                    className={inputClass}
                    value={f}
                    spellCheck={false}
                    list="model-suggestions"
                    placeholder="Model name, e.g. gemini-3.6-flash"
                    onChange={(e) => setFallbacks(fallbacks.map((x, j) => (j === i ? e.target.value : x)))}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    className="!w-9 !px-0"
                    aria-label={`Remove fallback ${i + 1}`}
                    onClick={() => setFallbacks(fallbacks.filter((_, j) => j !== i))}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {fallbacks.length < MAX_FALLBACKS ? (
                <Button type="button" variant="ghost" size="sm" className="ml-5" onClick={() => setFallbacks([...fallbacks, ""])}>
                  <Plus className="h-3.5 w-3.5" /> Add fallback
                </Button>
              ) : null}
            </div>
            <datalist id="model-suggestions">
              {suggestions.map((s) => (
                <option key={s.name} value={s.name}>
                  {s.displayName}
                </option>
              ))}
            </datalist>
          </div>

          {checks.length ? (
            <ul className="stagger divide-y divide-line rounded-xl border border-line">
              {checks.map((c) => (
                <li key={c.model} className="flex items-center gap-3 px-3.5 py-2.5 text-sm">
                  {c.ok ? <CircleCheck className="h-4 w-4 shrink-0 text-success" /> : <CircleX className="h-4 w-4 shrink-0 text-danger" />}
                  <span className="font-mono text-[13px]">{c.model}</span>
                  <span className="min-w-0 flex-1 truncate text-right text-xs text-muted">{c.message}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <Button type="button" onClick={test} disabled={busy !== null || (!apiKey && !saved?.configured)}>
            {busy === "test" ? <Spinner /> : <CircleCheck className="h-4 w-4" />}
            {busy === "test" ? "Checking…" : "Check key & models"}
          </Button>
        </div>
      </Card>

      <Card>
        <CardHeader title={<span className="inline-flex items-center gap-2"><SlidersHorizontal className="h-4 w-4 text-muted" /> Processing</span>} />
        <div className="space-y-5 p-5">
          <Field
            label="Chunk length"
            hint="Each chunk is one Gemini request: 45–60 minutes uses half the quota of 30. Shorten only if the log warns about cut-off text."
          >
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={5}
                max={60}
                className={`${inputClass} !w-28`}
                value={chunkMinutes}
                onChange={(e) => setChunkMinutes(Number(e.target.value))}
              />
              <span className="text-sm text-muted">minutes (5–60)</span>
            </div>
          </Field>
          <div className="rounded-xl border border-line px-4 py-3">
            <Switch
              checked={keepSource}
              onChange={setKeepSource}
              label="Keep the downloaded or uploaded file"
              description="Links are downloaded as audio only (smaller and faster). Turn off to save disk space — the small audio chunks are always kept."
            />
          </div>
        </div>
      </Card>

      {message ? <Alert kind={message.kind}>{message.text}</Alert> : null}

      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" size="lg" disabled={busy !== null}>
          {busy === "save" ? <Spinner /> : null}
          {busy === "save" ? "Saving" : welcome ? "Save and continue" : "Save settings"}
        </Button>
        <span className="text-xs text-muted">Changes apply to new jobs and when you press Resume.</span>
      </div>

      {usage && usage.models.length ? (
        <Card>
          <CardHeader
            title="Today's usage"
            description={`Successful requests sent by this app. Free quotas reset at midnight Pacific time — in about ${usage.resetsIn}.`}
            action={
              <Button type="button" variant="ghost" size="sm" onClick={loadUsage}>
                Refresh
              </Button>
            }
          />
          <ul className="divide-y divide-line">
            {usage.models.map((u) => (
              <li key={u.model} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{u.model}</span>
                {u.exhausted ? (
                  <span className="rounded-full bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger">Used up today</span>
                ) : u.missing ? (
                  <span className="rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning">Not available</span>
                ) : null}
                <span className="w-24 text-right text-xs tabular-nums text-muted">
                  {u.requests} request{u.requests === 1 ? "" : "s"}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </form>
  );
}
