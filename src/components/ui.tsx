"use client";

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { ChevronDown, CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert } from "lucide-react";
import type { JobStatus } from "@/lib/types";

/* ───────── Minimal UI kit: one clear primary action, quiet secondary ones ───────── */

type Variant = "primary" | "accent" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-ink text-white shadow-xs hover:bg-[#2b2b30]",
  accent: "bg-accent text-accent-ink shadow-xs hover:bg-accent-hover",
  secondary: "border border-line bg-card text-ink shadow-xs hover:bg-hover hover:border-line-strong",
  ghost: "text-muted hover:bg-hover hover:text-ink",
  danger: "border border-line bg-card text-danger shadow-xs hover:border-red-200 hover:bg-danger-soft",
};
const SIZES: Record<Size, string> = {
  sm: "h-8 gap-1.5 rounded-lg px-2.5 text-xs",
  md: "h-9 gap-2 rounded-lg px-3.5 text-sm",
  lg: "h-11 gap-2 rounded-xl px-5 text-[15px]",
};

export function buttonClass(variant: Variant = "secondary", size: Size = "md", extra = ""): string {
  return `inline-flex shrink-0 select-none items-center justify-center font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 ${VARIANTS[variant]} ${SIZES[size]} ${extra}`;
}

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return <button {...props} className={buttonClass(variant, size, className)} />;
}

export function Spinner({ className = "h-4 w-4" }: { className?: string }) {
  return <LoaderCircle className={`animate-spin ${className}`} aria-hidden />;
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <section className={`animate-fade-in rounded-2xl border border-line bg-card shadow-card ${className}`}>{children}</section>
  );
}

/** Card section header: title, one-line description, optional action on the right. */
export function CardHeader({ title, description, action }: { title: ReactNode; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-3 border-b border-line px-5 py-4">
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
        {description ? <p className="mt-0.5 text-sm text-muted">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}

const ALERT = {
  error: { cls: "border-red-200 bg-danger-soft text-red-900", Icon: CircleAlert, icon: "text-danger" },
  warn: { cls: "border-amber-200 bg-warning-soft text-amber-950", Icon: TriangleAlert, icon: "text-warning" },
  info: { cls: "border-sky-200 bg-info-soft text-sky-950", Icon: Info, icon: "text-info" },
  ok: { cls: "border-green-200 bg-success-soft text-green-950", Icon: CircleCheck, icon: "text-success" },
} as const;

export function Alert({
  kind = "error",
  title,
  children,
  action,
}: {
  kind?: keyof typeof ALERT;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const a = ALERT[kind];
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      className={`animate-fade-in flex gap-3 rounded-xl border px-4 py-3 text-sm [overflow-wrap:anywhere] ${a.cls}`}
    >
      <a.Icon className={`mt-0.5 h-4 w-4 shrink-0 ${a.icon}`} aria-hidden />
      <div className="min-w-0 flex-1 space-y-0.5">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className="leading-relaxed">{children}</div> : null}
      </div>
      {action}
    </div>
  );
}

/** Friendly status names: "interrupted" reads as "Paused" because Resume continues it. */
export const STATUS_LABEL: Record<JobStatus, string> = {
  uploading: "Uploading",
  queued: "Queued",
  running: "Processing",
  ready: "Ready",
  error: "Failed",
  cancelled: "Cancelled",
  interrupted: "Paused",
};

const STATUS_STYLE: Record<JobStatus, string> = {
  uploading: "bg-accent-soft text-accent",
  queued: "bg-hover text-muted",
  running: "bg-accent-soft text-accent",
  ready: "bg-success-soft text-success",
  error: "bg-danger-soft text-danger",
  cancelled: "bg-hover text-muted",
  interrupted: "bg-warning-soft text-warning",
};

export function StatusBadge({ status }: { status: JobStatus }) {
  const busy = status === "running" || status === "uploading";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLE[status]}`}>
      {busy ? <Spinner className="h-3 w-3" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {STATUS_LABEL[status]}
    </span>
  );
}

/** Thin progress bar. Without a known total it shows an indeterminate sweep. */
export function ProgressBar({ value, max, className = "" }: { value: number; max: number; className?: string }) {
  const known = max > 0;
  const pct = known ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div
      className={`relative h-1.5 w-full overflow-hidden rounded-full bg-[#ececef] ${className}`}
      role="progressbar"
      aria-valuenow={known ? Math.round(pct) : undefined}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      {known ? (
        <div className="h-full rounded-full bg-accent transition-[width] duration-500 ease-out" style={{ width: `${pct}%` }} />
      ) : (
        <div className="absolute inset-y-0 animate-indeterminate rounded-full bg-accent" />
      )}
    </div>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-sm font-medium">{label}</span>
      {children}
      {hint ? <span className="block text-xs leading-relaxed text-muted">{hint}</span> : null}
    </label>
  );
}

export const inputClass =
  "h-10 w-full rounded-lg border border-line bg-card px-3 text-sm shadow-xs outline-none transition-[border-color,box-shadow] placeholder:text-subtle hover:border-line-strong focus:border-accent focus:ring-4 focus:ring-accent/10 focus-visible:outline-none disabled:opacity-60";

/** On/off switch with a label and optional description. */
export function Switch({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-1">
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        {description ? <span className="mt-0.5 block text-xs leading-relaxed text-muted">{description}</span> : null}
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="h-5 w-9 rounded-full bg-[#dcdce0] transition-colors peer-checked:bg-accent peer-focus-visible:ring-4 peer-focus-visible:ring-accent/20" />
        <span className="absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-xs transition-transform peer-checked:translate-x-4" />
      </span>
    </label>
  );
}

/** Segmented control (two or three mutually exclusive choices). */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  size = "md",
}: {
  options: { id: T; label: ReactNode }[];
  value: T;
  onChange: (id: T) => void;
  size?: "sm" | "md";
}) {
  return (
    <div role="tablist" className="inline-flex rounded-xl bg-[#efeff1] p-1">
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.id)}
            className={`inline-flex items-center gap-1.5 rounded-lg font-medium transition-all ${
              size === "sm" ? "px-2.5 py-1 text-xs" : "px-3.5 py-1.5 text-sm"
            } ${active ? "bg-card text-ink shadow-xs" : "text-muted hover:text-ink"}`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Underline tabs for the results area. */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: ReactNode; disabled?: boolean }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div role="tablist" className="flex gap-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={t.disabled}
            onClick={() => onChange(t.id)}
            className={`relative inline-flex shrink-0 items-center gap-2 whitespace-nowrap px-3 py-3 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              active ? "text-ink" : "text-muted hover:text-ink"
            }`}
          >
            {t.label}
            <span
              className={`absolute inset-x-2 bottom-0 h-0.5 rounded-full transition-all ${active ? "bg-ink" : "bg-transparent"}`}
            />
          </button>
        );
      })}
    </div>
  );
}

/** Collapsible section with a chevron. */
export function Disclosure({
  title,
  description,
  icon,
  defaultOpen = false,
  badge,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  defaultOpen?: boolean;
  badge?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="rounded-xl border border-line bg-card">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition-colors hover:bg-hover/60"
      >
        {icon ? <span className="text-muted">{icon}</span> : null}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-medium">
            {title}
            {badge}
          </span>
          {description ? <span className="block text-xs text-muted">{description}</span> : null}
        </span>
        <ChevronDown className={`h-4 w-4 text-muted transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? <div className="animate-fade-in space-y-4 border-t border-line px-4 py-4">{children}</div> : null}
    </div>
  );
}

/** Small dropdown menu (e.g. Download ▾). Closes on outside click or Escape. */
export function Menu({ button, children }: { button: (open: boolean) => ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative" onClick={() => setOpen(!open)}>
      {button(open)}
      {open ? (
        <div className="animate-fade-in absolute right-0 z-30 mt-1.5 min-w-52 rounded-xl border border-line bg-card p-1 shadow-pop">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export const menuItemClass =
  "flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-ink transition-colors hover:bg-hover";

export function PageHeader({
  title,
  description,
  action,
  back,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  back?: ReactNode;
}) {
  return (
    <div className="animate-fade-in flex flex-wrap items-end gap-4">
      <div className="min-w-0 flex-1 space-y-1">
        {back}
        <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">{title}</h1>
        {description ? <p className="text-[15px] text-muted">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.body && typeof init.body === "string" ? { "Content-Type": "application/json", ...init?.headers } : init?.headers,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}
