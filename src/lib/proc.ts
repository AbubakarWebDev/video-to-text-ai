import "server-only";
import { spawn, execFile } from "node:child_process";
import { abortError } from "./fsutil";
import { toolEnv } from "./system";

const isWindows = process.platform === "win32";

export interface RunOptions {
  signal?: AbortSignal;
  cwd?: string;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

export interface RunResult {
  code: number;
  /** Last ~40 stderr lines, for error messages. */
  stderrTail: string[];
}

/** Calls `onLine` for each line; treats "\r" as a line break too (progress bars). */
function lineSplitter(onLine: (line: string) => void) {
  let buf = "";
  return {
    push(chunk: Buffer) {
      buf += chunk.toString("utf8");
      const parts = buf.split(/\r\n|\r|\n/);
      buf = parts.pop() ?? "";
      for (const p of parts) if (p.trim()) onLine(p);
    },
    flush() {
      if (buf.trim()) onLine(buf);
      buf = "";
    },
  };
}

/** Kill a process and its children (yt-dlp spawns ffmpeg for HLS downloads). */
function killTree(pid: number) {
  if (isWindows) {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    try {
      process.kill(-pid, "SIGKILL"); // whole process group (we spawn detached)
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
}

/** Spawn an executable (never through a shell) and stream its output line by line. */
export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(abortError());
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: toolEnv(),
      windowsHide: true,
      detached: !isWindows,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stderrTail: string[] = [];
    const out = lineSplitter((l) => opts.onStdoutLine?.(l));
    const err = lineSplitter((l) => {
      stderrTail.push(l);
      if (stderrTail.length > 40) stderrTail.shift();
      opts.onStderrLine?.(l);
    });
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      if (child.pid) killTree(child.pid);
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.on("error", (e) => {
      opts.signal?.removeEventListener("abort", onAbort);
      reject(e);
    });
    child.on("close", (code) => {
      opts.signal?.removeEventListener("abort", onAbort);
      out.flush();
      err.flush();
      if (aborted) return reject(abortError());
      resolve({ code: code ?? -1, stderrTail });
    });
  });
}

/** Run and capture stdout fully (for short commands like ffprobe / --version). */
export function capture(cmd: string, args: string[], timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { env: toolEnv(), windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || "").trim().split(/\r?\n/).slice(-3).join(" ");
          return reject(new Error(detail || error.message));
        }
        resolve(String(stdout));
      },
    );
  });
}
