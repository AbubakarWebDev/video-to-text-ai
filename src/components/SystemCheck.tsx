"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, CircleAlert, CircleCheck, CircleX, Copy, RefreshCw, Wrench } from "lucide-react";
import { Alert, Button, Card, CardHeader, Spinner, apiFetch } from "./ui";
import type { ToolStatus } from "@/lib/types";

export function SystemCheck() {
  const [tools, setTools] = useState<ToolStatus[] | null>(null);
  const [platform, setPlatform] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const r = await apiFetch<{ platform: string; tools: ToolStatus[] }>(`/api/system${refresh ? "?refresh=1" : ""}`);
      setTools(r.tools);
      setPlatform(r.platform);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    apiFetch<{ platform: string; tools: ToolStatus[] }>("/api/system").then(
      (r) => {
        setTools(r.tools);
        setPlatform(r.platform);
      },
      (e: Error) => setError(e.message),
    );
  }, []);

  async function copy(cmd: string) {
    await navigator.clipboard.writeText(cmd);
    setCopied(cmd);
    setTimeout(() => setCopied(null), 1500);
  }

  const missingRequired = tools?.filter((t) => t.required && !t.found) ?? [];

  return (
    <Card>
      <CardHeader
        title={<span className="inline-flex items-center gap-2"><Wrench className="h-4 w-4 text-muted" /> System check</span>}
        description={
          missingRequired.length
            ? "Some required tools are missing — install them with the command shown, then re-check."
            : "Tools the app uses on this computer."
        }
        action={
          <Button size="sm" onClick={() => load(true)} disabled={loading}>
            {loading ? <Spinner className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />} Re-check
          </Button>
        }
      />
      {error ? (
        <div className="p-5">
          <Alert>{error}</Alert>
        </div>
      ) : null}
      {!tools ? (
        <div className="space-y-3 p-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-5 w-2/3" />
          ))}
        </div>
      ) : (
        <ul className="stagger divide-y divide-line">
          {tools.map((t) => (
            <li key={t.id} className="flex items-start gap-3 px-5 py-3.5">
              {t.found ? (
                <CircleCheck className="mt-0.5 h-[18px] w-[18px] shrink-0 text-success" />
              ) : t.required ? (
                <CircleX className="mt-0.5 h-[18px] w-[18px] shrink-0 text-danger" />
              ) : (
                <CircleAlert className="mt-0.5 h-[18px] w-[18px] shrink-0 text-warning" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-sm font-medium">{t.label ?? t.id}</span>
                  {!t.required ? <span className="text-xs text-subtle">recommended</span> : null}
                  {t.found && t.version ? <span className="truncate text-xs text-subtle">{t.version}</span> : null}
                </div>
                <p className="text-xs text-muted">{t.purpose}</p>
                {!t.found ? (
                  <div className="mt-2 flex max-w-full items-center gap-1 rounded-lg border border-line bg-bg py-1 pl-3 pr-1">
                    <code className="min-w-0 flex-1 truncate font-mono text-xs">{t.installCommand}</code>
                    <Button variant="ghost" size="sm" onClick={() => copy(t.installCommand)} aria-label="Copy command">
                      {copied === t.installCommand ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied === t.installCommand ? "Copied" : "Copy"}
                    </Button>
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {missingRequired.length > 0 && platform === "win32" ? (
        <p className="border-t border-line px-5 py-3 text-xs text-muted">
          Run the command in PowerShell, then press <b className="font-medium text-ink">Re-check</b> — no need to restart the app.
        </p>
      ) : null}
    </Card>
  );
}
