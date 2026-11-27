"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Play, Plus } from "lucide-react";
import { buttonClass } from "./ui";

const LINKS = [
  { href: "/", label: "Jobs", match: (p: string) => p === "/" || p.startsWith("/jobs") },
  { href: "/settings", label: "Settings", match: (p: string) => p.startsWith("/settings") },
];

export function NavBar() {
  const pathname = usePathname();
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-bg/80 backdrop-blur-md">
      <nav className="mx-auto flex h-16 max-w-5xl items-center gap-1 px-4 sm:px-6">
        <Link href="/" className="mr-2 flex items-center gap-2.5 sm:mr-4" aria-label="Video to Text — home">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-ink text-white shadow-xs">
            <Play className="h-3.5 w-3.5 fill-current" />
          </span>
          <span className="hidden text-[15px] font-semibold tracking-tight sm:inline">Video to Text</span>
        </Link>
        {LINKS.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              l.match(pathname) ? "bg-card text-ink shadow-xs ring-1 ring-line" : "text-muted hover:bg-hover hover:text-ink"
            }`}
          >
            {l.label}
          </Link>
        ))}
        <Link href="/new" className={buttonClass("primary", "md", "ml-auto")}>
          <Plus className="h-4 w-4" /> New job
        </Link>
      </nav>
    </header>
  );
}
