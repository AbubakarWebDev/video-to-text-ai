import "server-only";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BrowserName, BrowserProfile } from "./types";

// Chrome, Edge and Brave keep one cookie store per profile, and yt-dlp reads the "Default" profile
// unless told otherwise. People with several profiles are usually logged in somewhere else, so the
// app lists the profiles (names only, from the browser's "Local State" file) and lets them choose.

type ChromiumBrowser = Extract<BrowserName, "chrome" | "edge" | "brave">;

export function isChromium(browser: BrowserName): browser is ChromiumBrowser {
  return browser === "chrome" || browser === "edge" || browser === "brave";
}

function userDataDir(browser: ChromiumBrowser): string {
  const home = os.homedir();
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return {
      chrome: path.join(local, "Google", "Chrome", "User Data"),
      edge: path.join(local, "Microsoft", "Edge", "User Data"),
      brave: path.join(local, "BraveSoftware", "Brave-Browser", "User Data"),
    }[browser];
  }
  if (process.platform === "darwin") {
    const support = path.join(home, "Library", "Application Support");
    return {
      chrome: path.join(support, "Google", "Chrome"),
      edge: path.join(support, "Microsoft Edge"),
      brave: path.join(support, "BraveSoftware", "Brave-Browser"),
    }[browser];
  }
  const config = process.env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  return {
    chrome: path.join(config, "google-chrome"),
    edge: path.join(config, "microsoft-edge"),
    brave: path.join(config, "BraveSoftware", "Brave-Browser"),
  }[browser];
}

interface LocalState {
  profile?: {
    last_used?: string;
    info_cache?: Record<string, { name?: string; user_name?: string }>;
  };
}

/** Profiles of a Chromium browser, the last-used one first. Empty for Firefox or when none are found. */
export async function listBrowserProfiles(browser: BrowserName): Promise<BrowserProfile[]> {
  if (!isChromium(browser)) return [];
  let state: LocalState;
  try {
    state = JSON.parse(await fs.readFile(path.join(userDataDir(browser), "Local State"), "utf8")) as LocalState;
  } catch {
    return [];
  }
  const cache = state.profile?.info_cache ?? {};
  const lastUsed = state.profile?.last_used ?? "Default";
  return Object.entries(cache)
    .filter(([id]) => isSafeProfileId(id))
    .map(([id, info]) => ({
      id,
      name: info.name?.trim() || id,
      account: info.user_name?.trim() || null,
      lastUsed: id === lastUsed,
    }))
    .sort((a, b) => Number(b.lastUsed) - Number(a.lastUsed) || a.name.localeCompare(b.name));
}

/**
 * Profile folder names look like "Default" or "Profile 2". Anything else is refused: the value ends up in
 * yt-dlp's "BROWSER:PROFILE" argument, where a ":" or a path would mean something else.
 */
export function isSafeProfileId(id: string): boolean {
  return /^[\w .()-]{1,80}$/.test(id) && !id.includes("..");
}

/** The yt-dlp `--cookies-from-browser` value, e.g. "chrome:Profile 2". */
export function cookiesFromBrowserArg(browser: BrowserName, profile: string | null | undefined): string {
  return profile && isChromium(browser) && isSafeProfileId(profile) ? `${browser}:${profile}` : browser;
}
