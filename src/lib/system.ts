import "server-only";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import type { ToolStatus } from "./types";

/** Command-line tools found on PATH (the browser is found separately, see findBrowser). */
type ToolId = Exclude<ToolStatus["id"], "browser">;
const isWindows = process.platform === "win32";

const TOOL_INFO: Record<ToolId, { required: boolean; purpose: string; winget: string; brew: string }> = {
  ffmpeg: {
    required: true,
    purpose: "Converts video to small audio chunks.",
    winget: "winget install --id Gyan.FFmpeg -e",
    brew: "brew install ffmpeg",
  },
  ffprobe: {
    required: true,
    purpose: "Measures audio length (installed together with ffmpeg).",
    winget: "winget install --id Gyan.FFmpeg -e",
    brew: "brew install ffmpeg",
  },
  "yt-dlp": {
    required: true,
    purpose: "Downloads videos from links (YouTube, Loom, Vimeo, Instagram, TikTok, .m3u8 and many more).",
    winget: "winget install --id yt-dlp.yt-dlp -e",
    brew: "brew install yt-dlp",
  },
  deno: {
    required: false,
    purpose: "JavaScript runtime that recent yt-dlp versions need for YouTube links.",
    winget: "winget install --id DenoLand.Deno -e",
    brew: "brew install deno",
  },
};

interface ToolCache {
  resolved: Partial<Record<ToolId, string | null>>;
  extraDirs: string[];
}

const g = globalThis as unknown as { __v2tTools?: ToolCache };
function cache(): ToolCache {
  g.__v2tTools ??= { resolved: {}, extraDirs: [] };
  return g.__v2tTools;
}

function pathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
}

function expandWinVars(p: string): string {
  return p.replace(/%([^%]+)%/g, (_, name: string) => process.env[name] ?? `%${name}%`);
}

function regQueryPath(key: string): Promise<string[]> {
  return new Promise((resolve) => {
    execFile("reg", ["query", key, "/v", "Path"], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err) return resolve([]);
      const line = String(stdout)
        .split(/\r?\n/)
        .find((l) => /\sREG_(EXPAND_)?SZ\s/.test(l));
      if (!line) return resolve([]);
      const value = line.split(/\sREG_(?:EXPAND_)?SZ\s+/)[1] ?? "";
      resolve(value.split(";").map((s) => expandWinVars(s.trim())).filter(Boolean));
    });
  });
}

/**
 * Directories to search besides the server's own PATH. After `winget install`, the running
 * Node process still has the old PATH, so we re-read it from the registry and also look in
 * winget's shim folder. That way "Re-check" works without restarting `npm run dev`.
 */
async function discoverExtraDirs(): Promise<string[]> {
  const dirs: string[] = [];
  if (isWindows) {
    const local = process.env.LOCALAPPDATA;
    if (local) dirs.push(path.join(local, "Microsoft", "WinGet", "Links"));
    dirs.push(...(await regQueryPath("HKCU\\Environment")));
    dirs.push(
      ...(await regQueryPath("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment")),
    );
    const home = process.env.USERPROFILE;
    if (home) dirs.push(path.join(home, ".deno", "bin"));
  } else {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin", path.join(process.env.HOME ?? "", ".deno", "bin"));
  }
  return [...new Set(dirs)];
}

function searchDirs(): string[] {
  const own = (process.env[pathKey(process.env)] ?? "").split(path.delimiter).filter(Boolean);
  return [...new Set([...own, ...cache().extraDirs])];
}

function findExecutable(name: string): string | null {
  const exts = isWindows
    ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").map((e) => e.toLowerCase())
    : [""];
  for (const dir of searchDirs()) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile()) return candidate;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/** Environment for child processes: PATH extended with the directories where our tools live. */
export function toolEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const key = pathKey(env);
  const toolDirs = Object.values(cache().resolved)
    .filter((p): p is string => Boolean(p))
    .map((p) => path.dirname(p));
  env[key] = [...new Set([...toolDirs, ...searchDirs()])].join(path.delimiter);
  return env;
}

function getVersion(file: string, id: ToolId): Promise<string | null> {
  const args = id === "yt-dlp" ? ["--version"] : id === "deno" ? ["--version"] : ["-version"];
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      if (err) return resolve(null);
      const first = String(stdout).split(/\r?\n/)[0]?.trim() ?? "";
      resolve(first.slice(0, 120) || null);
    });
  });
}

export interface BrowserExecutable {
  name: string;
  path: string;
}

/** Install locations of Chromium-based browsers, most suitable first. */
function browserCandidates(): BrowserExecutable[] {
  if (isWindows) {
    const roots = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(
      (r): r is string => Boolean(r),
    );
    const apps: [string, string[]][] = [
      ["Google Chrome", ["Google", "Chrome", "Application", "chrome.exe"]],
      ["Microsoft Edge", ["Microsoft", "Edge", "Application", "msedge.exe"]],
      ["Brave", ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"]],
    ];
    return apps.flatMap(([name, parts]) => roots.map((r) => ({ name, path: path.join(r, ...parts) })));
  }
  if (process.platform === "darwin") {
    const apps: [string, string][] = [
      ["Google Chrome", "Google Chrome.app/Contents/MacOS/Google Chrome"],
      ["Microsoft Edge", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
      ["Brave", "Brave Browser.app/Contents/MacOS/Brave Browser"],
      ["Chromium", "Chromium.app/Contents/MacOS/Chromium"],
    ];
    const roots = ["/Applications", path.join(process.env.HOME ?? "", "Applications")];
    return apps.flatMap(([name, rel]) => roots.map((r) => ({ name, path: path.join(r, rel) })));
  }
  const bins: [string, string][] = [
    ["Google Chrome", "google-chrome"],
    ["Google Chrome", "google-chrome-stable"],
    ["Chromium", "chromium"],
    ["Chromium", "chromium-browser"],
    ["Microsoft Edge", "microsoft-edge"],
    ["Brave", "brave-browser"],
  ];
  return bins.flatMap(([name, bin]) => ["/usr/bin", "/usr/local/bin", "/snap/bin"].map((d) => ({ name, path: path.join(d, bin) })));
}

/**
 * The installed Chrome / Edge / Brave, used (headless) to find the video on pages yt-dlp
 * doesn't understand. Never started just to check, because on Windows `chrome --version` opens a window.
 */
export function findBrowser(): BrowserExecutable | null {
  for (const c of browserCandidates()) {
    try {
      if (fs.statSync(c.path).isFile()) return c;
    } catch {
      /* not installed here */
    }
  }
  return null;
}

function browserStatus(): ToolStatus {
  const b = findBrowser();
  return {
    id: "browser",
    label: "Chrome / Edge",
    found: Boolean(b),
    path: b?.path ?? null,
    version: b?.name ?? null,
    required: false,
    purpose: "Opens pages that yt-dlp can't read itself (e.g. a Skool lesson) to find the video on them.",
    installCommand: isWindows || process.platform !== "darwin" ? "winget install --id Google.Chrome -e" : "brew install --cask google-chrome",
  };
}

/** Resolve all tools. `refresh` re-reads PATH from the registry (used by the Re-check button). */
export async function checkTools(refresh = false): Promise<ToolStatus[]> {
  const c = cache();
  if (refresh || c.extraDirs.length === 0) {
    c.extraDirs = await discoverExtraDirs();
    c.resolved = {};
  }
  const ids = Object.keys(TOOL_INFO) as ToolId[];
  const tools = await Promise.all(
    ids.map(async (id) => {
      const p = findExecutable(id);
      c.resolved[id] = p;
      const version = p ? await getVersion(p, id) : null;
      const info = TOOL_INFO[id];
      return {
        id,
        found: Boolean(p && version !== null),
        path: p,
        version,
        required: info.required,
        purpose: info.purpose,
        installCommand: isWindows || process.platform !== "darwin" ? info.winget : info.brew,
      } satisfies ToolStatus;
    }),
  );
  return [...tools, browserStatus()];
}

/** Absolute path to a tool, or a clear error telling the user to open Settings → System check. */
export async function requireTool(id: ToolId): Promise<string> {
  const c = cache();
  if (c.resolved[id] === undefined) await checkTools(false);
  let p = c.resolved[id];
  if (!p) {
    await checkTools(true);
    p = c.resolved[id];
  }
  if (!p) {
    throw new Error(
      `${id} was not found. Open Settings → System check and run: ${TOOL_INFO[id].winget}`,
    );
  }
  return p;
}
