import "server-only";
import type { Browser, BrowserContext, Frame, Page, Request, Response } from "playwright-core";
import { findBrowser } from "./system";
import { abortError, sleep } from "./fsutil";
import { scrubUrlSecrets } from "./download";
import type { BrowserCookie } from "./cookies";

// When yt-dlp doesn't understand a link (a Skool lesson, a course page, a blog post with a video…),
// open the page in a headless Chrome/Edge, start the video, and watch which stream it loads. Whatever
// it finds goes back to yt-dlp. Embedded players from sites yt-dlp knows (YouTube, Vimeo, Loom…)
// are handed over as embed links, since yt-dlp gets better quality from those than from a raw stream.

export type CandidateKind = "embed" | "hls" | "dash" | "file";

export interface MediaCandidate {
  /** URL to give yt-dlp. */
  url: string;
  kind: CandidateKind;
  /** Page the request came from; sent as Referer (some hosts refuse requests without it). */
  referer: string | null;
  /** Human-readable, for the log, e.g. "HLS stream (stream.mux.com)". */
  description: string;
}

export interface ResolveResult {
  /** Best first. */
  candidates: MediaCandidate[];
  pageTitle: string | null;
  /** The page asked for a login (or redirected to one) and no video was found. */
  loginWall: boolean;
  /** The page set up encrypted (DRM) playback; such streams can't be downloaded. */
  drm: boolean;
  /**
   * The site sent the browser somewhere else (e.g. a Skool lesson → the community's About page, or a
   * login page). That's what logged-out visitors see, so any video found there is the wrong one.
   */
  redirectedTo: string | null;
}

export interface ResolveOptions {
  pageUrl: string;
  cookies: BrowserCookie[];
  signal: AbortSignal;
  log: (level: "info" | "warn", msg: string) => void;
  /** Total time to spend looking for the video after the page has loaded. */
  searchMs?: number;
}

/** Embedded players that yt-dlp has extractors for. */
const EMBED_HOSTS: { re: RegExp; name: string }[] = [
  { re: /^https?:\/\/(www\.)?(youtube\.com|youtube-nocookie\.com)\/embed\/[\w-]{6,}/i, name: "YouTube" },
  { re: /^https?:\/\/player\.vimeo\.com\/video\/\d+/i, name: "Vimeo" },
  { re: /^https?:\/\/(www\.)?loom\.com\/(embed|share)\/[0-9a-f]{16,}/i, name: "Loom" },
  { re: /^https?:\/\/(fast\.)?wistia\.(net|com)\/embed\/(iframe|medias)\/\w+/i, name: "Wistia" },
  { re: /^https?:\/\/[\w-]+\.wistia\.com\/medias\/\w+/i, name: "Wistia" },
  { re: /^https?:\/\/play\.vidyard\.com\/[\w-]+/i, name: "Vidyard" },
  { re: /^https?:\/\/(www\.)?dailymotion\.com\/embed\/video\/\w+/i, name: "Dailymotion" },
  { re: /^https?:\/\/geo\.dailymotion\.com\/player.*[?&]video=\w+/i, name: "Dailymotion" },
  { re: /^https?:\/\/streamable\.com\/[eo]\/\w+/i, name: "Streamable" },
  { re: /^https?:\/\/player\.mux\.com\/[\w-]+/i, name: "Mux" },
  { re: /^https?:\/\/(www\.)?facebook\.com\/plugins\/video\.php/i, name: "Facebook" },
  { re: /^https?:\/\/(www\.)?instagram\.com\/(p|reel)\/[\w-]+\/embed/i, name: "Instagram" },
  { re: /^https?:\/\/(www\.)?tiktok\.com\/embed(\/v2)?\/\d+/i, name: "TikTok" },
  { re: /^https?:\/\/drive\.google\.com\/file\/d\/[\w-]+/i, name: "Google Drive" },
  { re: /^https?:\/\/rumble\.com\/embed\/\w+/i, name: "Rumble" },
  { re: /^https?:\/\/players\.brightcove\.net\/\d+\//i, name: "Brightcove" },
  { re: /^https?:\/\/cdn\.jwplayer\.com\/players\/\w+/i, name: "JW Player" },
  { re: /^https?:\/\/(cdnapisec|www)\.kaltura\.com\/.*\/(embedIframeJs|embedPlaykitJs)\//i, name: "Kaltura" },
];

/** Requests that are never the video we want: ads, analytics, YouTube's internal media URLs. */
const IGNORED_HOSTS =
  /(^|\.)(doubleclick\.net|googlesyndication\.com|googleadservices\.com|imasdk\.googleapis\.com|googlevideo\.com|moatads\.com|innovid\.com|springserve\.com|spotxchange\.com|adnxs\.com|amazon-adsystem\.com)$/i;

/** HLS / DASH segments: pieces of a stream, not something to download on their own. */
const SEGMENT_EXT = /\.(ts|m4s|aac|cmfv|cmfa|vtt|webvtt|key|init)$/i;
const FILE_EXT = /\.(mp4|m4v|webm|mov|mkv|mp3|m4a|ogg|oga|opus|wav|flac)$/i;

const LOGIN_PATH = /\/(login|log-in|signin|sign-in|sign_in|auth|account\/login|users\/sign_in)(\/|$|\?)/i;

const KIND_RANK: Record<CandidateKind, number> = { hls: 0, dash: 1, file: 2, embed: 3 };

/**
 * Did the site move the browser away from the pasted page? Going deeper (a course page opening its
 * first lesson) or changing only the query or #hash is fine; another path on the same site, or a login
 * page anywhere, is not.
 */
export function movedAway(requested: string, now: string): boolean {
  let a: URL;
  let b: URL;
  try {
    a = new URL(requested);
    b = new URL(now);
  } catch {
    return false;
  }
  if (LOGIN_PATH.test(b.pathname + b.search) && !LOGIN_PATH.test(a.pathname + a.search)) return true;
  const host = (u: URL) => u.hostname.toLowerCase().replace(/^www\./, "");
  if (host(a) !== host(b)) return false; // e.g. a short link opening the real page
  const norm = (p: string) => decodeURIComponent(p).replace(/\/+$/, "").toLowerCase() || "/";
  const from = norm(a.pathname);
  const to = norm(b.pathname);
  return to !== from && !to.startsWith(`${from}/`);
}

/** Sites whose pages yt-dlp can't read but could misread: open them in the browser straight away. */
export function prefersBrowser(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    // Skool sends logged-out visitors to the community's About page, which has a public intro video.
    return (host === "skool.com" || host.endsWith(".skool.com")) && !isDirectMediaUrl(url);
  } catch {
    return false;
  }
}

export function embedName(url: string): string | null {
  return EMBED_HOSTS.find((h) => h.re.test(url))?.name ?? null;
}

/** A link straight to a stream or media file (as opposed to a page): no point opening it in a browser. */
export function isDirectMediaUrl(url: string): boolean {
  try {
    const p = new URL(url).pathname;
    return /\.(m3u8|mpd)$/i.test(p) || FILE_EXT.test(p);
  } catch {
    return false;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "?";
  }
}

function classify(url: string, contentType: string | null, resourceType: string | null): CandidateKind | null {
  if (!/^https?:/i.test(url)) return null; // blob:, data:
  let pathname: string;
  try {
    const u = new URL(url);
    if (IGNORED_HOSTS.test(u.hostname)) return null;
    pathname = u.pathname;
  } catch {
    return null;
  }
  const ct = (contentType ?? "").toLowerCase();
  if (/\.m3u8$/i.test(pathname) || ct.includes("mpegurl")) return "hls";
  if (/\.mpd$/i.test(pathname) || ct.includes("dash+xml")) return "dash";
  if (SEGMENT_EXT.test(pathname)) return null;
  if (FILE_EXT.test(pathname)) return "file";
  if (resourceType === "media" || /^(video|audio)\//.test(ct)) return "file";
  return null;
}

function userAgentFor(version: string): string {
  const major = version.split(".")[0] || "130";
  const platform =
    process.platform === "win32"
      ? "Windows NT 10.0; Win64; x64"
      : process.platform === "darwin"
        ? "Macintosh; Intel Mac OS X 10_15_7"
        : "X11; Linux x86_64";
  // The default headless user agent says "HeadlessChrome", which many sites block.
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/**
 * Flags encrypted (DRM) playback in every frame. Only attaching keys to a <video> counts: many players
 * merely probe for DRM support (navigator.requestMediaKeySystemAccess) without using it.
 */
const DRM_PROBE = `(() => {
  const origSet = HTMLMediaElement.prototype.setMediaKeys;
  if (origSet) HTMLMediaElement.prototype.setMediaKeys = function (keys) { if (keys) window.__v2tDrm = true; return origSet.call(this, keys); };
})();`;

/**
 * Start every <video>/<audio> in a frame (muted, so autoplay rules allow it) and list what the frame
 * contains: media URLs (not blob:) and iframe sources, including lazy-loaded ones that haven't loaded yet.
 */
function scanFrame(): { media: string[]; iframes: string[] } {
  const media: string[] = [];
  const iframes: string[] = [];
  const isHttp = (u: string | null | undefined): u is string => Boolean(u && /^https?:/i.test(u));
  for (const el of Array.from(document.querySelectorAll<HTMLMediaElement>("video, audio"))) {
    try {
      el.muted = true;
      void el.play().catch(() => undefined);
    } catch {
      /* ignore */
    }
    const src = el.currentSrc || el.src;
    if (isHttp(src)) media.push(src);
    for (const s of Array.from(el.querySelectorAll("source"))) if (isHttp(s.src)) media.push(s.src);
  }
  for (const f of Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe"))) {
    for (const raw of [f.src, f.getAttribute("data-src"), f.getAttribute("data-lazy-src")]) {
      if (!raw) continue;
      try {
        const abs = new URL(raw, location.href).href;
        if (isHttp(abs)) iframes.push(abs);
      } catch {
        /* not a URL */
      }
    }
  }
  return { media, iframes };
}

const PLAY_SELECTORS = [
  ".vjs-big-play-button",
  ".ytp-large-play-button",
  ".plyr__control--overlaid",
  ".jw-display-icon-display",
  ".w-big-play-button",
  "media-play-button",
  "mux-player",
  "[data-testid*='play' i]",
  "button[aria-label*='play' i]",
  "[role='button'][aria-label*='play' i]",
  "button[title*='play' i]",
  "[class*='play-button' i]",
  "[class*='playButton' i]",
  "[class*='PlayButton' i]",
];

async function clickPlayButtons(frame: Frame): Promise<number> {
  let clicked = 0;
  for (const sel of PLAY_SELECTORS) {
    const loc = frame.locator(sel).first();
    try {
      if (await loc.isVisible({ timeout: 200 })) {
        await loc.click({ timeout: 1500, noWaitAfter: true });
        clicked++;
      }
    } catch {
      /* not clickable; try the next one */
    }
  }
  return clicked;
}

/**
 * Click the middle of the biggest video-looking thing on the page (a <video>, a player iframe, or a
 * thumbnail box). Many course sites show only a poster image until it's clicked.
 */
async function clickLargestPlayer(page: Page): Promise<boolean> {
  const box = await page
    .evaluate(() => {
      type Box = { x: number; y: number; w: number; h: number; area: number };
      const largest = (els: HTMLElement[], minW: number, minH: number): Box | null => {
        let best: Box | null = null;
        for (const el of els) {
          const r = el.getBoundingClientRect();
          const area = r.width * r.height;
          // Ignore small elements and anything that isn't roughly video-shaped.
          if (r.width < minW || r.height < minH || r.width / r.height > 3 || r.height / r.width > 2) continue;
          if (!best || area > best.area) best = { x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height, area };
        }
        return best;
      };
      const named = Array.from(
        document.querySelectorAll<HTMLElement>(
          "video, iframe, [class*='player' i], [class*='video' i], [class*='poster' i], [class*='thumbnail' i], " +
            "[data-testid*='video' i], [id*='player' i], [id*='video' i], [aria-label*='video' i]",
        ),
      );
      const hit = largest(named, 200, 120);
      if (hit) return hit;
      // Fallback: a large clickable box (a poster image that turns into the player when clicked).
      // Links are skipped so the click can't navigate away from the page.
      const clickable = Array.from(document.querySelectorAll<HTMLElement>("div, img, button, picture, span")).filter(
        (el) => !el.closest("a[href]") && getComputedStyle(el).cursor === "pointer",
      );
      return largest(clickable, 300, 170);
    })
    .catch(() => null);
  if (!box) return false;
  try {
    await page.evaluate(({ y, h }) => window.scrollTo(0, Math.max(0, y + h / 2 - window.innerHeight / 2)), box);
    const pos = await page.evaluate(({ x, y, w, h }) => ({ cx: x - window.scrollX + w / 2, cy: y - window.scrollY + h / 2 }), box);
    await page.mouse.click(pos.cx, pos.cy);
    return true;
  } catch {
    return false;
  }
}

async function evalInFrames<T>(page: Page, fn: () => T): Promise<{ frame: Frame; value: T }[]> {
  const out: { frame: Frame; value: T }[] = [];
  for (const frame of page.frames()) {
    try {
      out.push({ frame, value: await frame.evaluate(fn) });
    } catch {
      /* detached or cross-process frame that went away */
    }
  }
  return out;
}

async function readPageTitle(page: Page): Promise<string | null> {
  const t = await page
    .evaluate(() => {
      const og = document.querySelector<HTMLMetaElement>("meta[property='og:title'], meta[name='twitter:title']")?.content;
      return (og || document.title || "").trim();
    })
    .catch(() => "");
  return t ? t.replace(/\s+/g, " ").slice(0, 200) : null;
}

async function looksLikeLoginPage(page: Page, originalUrl: string): Promise<boolean> {
  const now = page.url();
  if (now !== originalUrl && LOGIN_PATH.test(new URL(now).pathname + new URL(now).search)) return true;
  return page
    .locator("input[type='password']")
    .first()
    .isVisible({ timeout: 300 })
    .catch(() => false);
}

/** Launch the installed Chrome/Edge headless. */
async function launch(): Promise<{ browser: Browser; name: string }> {
  const exe = findBrowser();
  if (!exe) {
    throw new Error(
      "This link needs a web browser to find the video, but Chrome or Edge wasn't found. " +
        "Install Google Chrome (see Settings → System check), or paste a direct .m3u8 link.",
    );
  }
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({
    executablePath: exe.path,
    headless: true,
    ignoreDefaultArgs: ["--enable-automation"],
    args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio", "--disable-blink-features=AutomationControlled"],
  });
  return { browser, name: exe.name };
}

async function addCookies(context: BrowserContext, cookies: BrowserCookie[]): Promise<number> {
  if (!cookies.length) return 0;
  try {
    await context.addCookies(cookies);
    return cookies.length;
  } catch {
    // One malformed cookie rejects the whole batch; add them one by one and skip the bad ones.
    let ok = 0;
    for (const c of cookies) {
      try {
        await context.addCookies([c]);
        ok++;
      } catch {
        /* skip */
      }
    }
    return ok;
  }
}

/** Open `pageUrl` headless and find the video it plays. */
export async function resolveWithBrowser(opts: ResolveOptions): Promise<ResolveResult> {
  if (opts.signal.aborted) throw abortError();
  const searchMs = opts.searchMs ?? 25_000;
  const { browser, name } = await launch();
  const onAbort = () => void browser.close().catch(() => undefined);
  opts.signal.addEventListener("abort", onAbort, { once: true });

  // Keyed by URL; `order` keeps the first-seen order (the first stream requested is usually the master playlist).
  const found = new Map<string, MediaCandidate & { order: number; master?: boolean }>();
  let order = 0;
  let licenseRequest = false;

  const add = (c: MediaCandidate) => {
    if (!found.has(c.url)) found.set(c.url, { ...c, order: order++ });
  };

  /** A stream requested from inside a known embedded player → hand yt-dlp the player instead. */
  const fromFrame = (frameUrl: string | null) => {
    const n = frameUrl ? embedName(frameUrl) : null;
    return n && frameUrl ? { name: n, url: frameUrl } : null;
  };

  const frameUrlOf = (req: Request): string | null => {
    try {
      return req.frame().url();
    } catch {
      return null; // service-worker requests have no frame
    }
  };

  /** Record a request if it's a stream or media file. */
  const consider = (req: Request, contentType: string | null) => {
    const url = req.url();
    if (found.has(url)) return;
    const kind = classify(url, contentType, req.resourceType());
    if (!kind) return;
    const frameUrl = frameUrlOf(req);
    const embed = fromFrame(frameUrl);
    if (embed) {
      add({ url: embed.url, kind: "embed", referer: opts.pageUrl, description: `embedded ${embed.name} player` });
      return;
    }
    const referer = req.headers()["referer"] ?? frameUrl ?? opts.pageUrl;
    add({ url, kind, referer, description: `${kind === "file" ? "video file" : `${kind.toUpperCase()} stream`} (${hostOf(url)})` });
  };

  const onRequest = (req: Request) => {
    if (/widevine|playready|fairplay|\/drm\/|\/license(\?|$)/i.test(req.url()) && req.method() === "POST") licenseRequest = true;
    consider(req, null);
  };

  // Some streams have no .m3u8 in the URL; their content type gives them away.
  const onResponse = (res: Response) => {
    const req = res.request();
    consider(req, res.headers()["content-type"] ?? null);
    const c = found.get(req.url());
    if (c?.kind !== "hls" || c.master !== undefined) return;
    // A master playlist lists the qualities (and separate audio); a media playlist is just one of them.
    res
      .text()
      .then((body) => {
        c.master = body.includes("#EXT-X-STREAM-INF");
      })
      .catch(() => undefined);
  };

  try {
    const context = await browser.newContext({
      userAgent: userAgentFor(browser.version()),
      viewport: { width: 1280, height: 800 },
      locale: "en-US",
    });
    const added = await addCookies(context, opts.cookies);
    if (opts.cookies.length) opts.log("info", `Browser: using ${added} cookies from your login.`);
    if (added < opts.cookies.length) {
      opts.log("warn", `Browser: ${opts.cookies.length - added} cookies were rejected by the browser, so a login may be missing.`);
    }
    await context.addInitScript(DRM_PROBE);
    context.on("request", onRequest);
    context.on("response", onResponse);

    const page = await context.newPage();
    // Popups (e.g. a player opening in a new tab) are closed; their requests were already seen.
    context.on("page", (p) => {
      if (p !== page) void p.close().catch(() => undefined);
    });

    opts.log("info", `Browser: opening the page in ${name} (headless)…`);
    await page.goto(opts.pageUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForLoadState("load", { timeout: 15_000 }).catch(() => undefined);
    if (opts.signal.aborted) throw abortError();

    const redirected = () => (movedAway(opts.pageUrl, page.url()) ? page.url() : null);
    if (redirected()) {
      opts.log("warn", `Browser: the site sent the browser to ${scrubUrlSecrets(page.url())} instead of the page you pasted.`);
      return { candidates: [], pageTitle: null, loginWall: true, drm: false, redirectedTo: page.url() };
    }

    const pageTitle = await readPageTitle(page);
    const streamsFound = () => [...found.values()].some((c) => c.kind !== "embed");
    const deadline = Date.now() + searchMs;
    let clickedPlayer = false;
    let streamSeenAt: number | null = null;

    for (let round = 0; Date.now() < deadline; round++) {
      if (opts.signal.aborted) throw abortError();
      if (redirected()) break; // single-page apps (like Skool) can redirect after the page has loaded
      // <video src="…mp4"> and embedded players present in the page.
      const frameUrls = page.frames().map((f) => f.url());
      for (const { frame, value } of await evalInFrames(page, scanFrame)) {
        if (fromFrame(frame.url())) continue; // inside a known player: the player itself is the candidate
        for (const src of value.media) {
          const kind = classify(src, null, "media");
          if (kind) add({ url: src, kind, referer: frame.url() || opts.pageUrl, description: `video file (${hostOf(src)})` });
        }
        frameUrls.push(...value.iframes);
      }
      for (const u of frameUrls) {
        const embed = fromFrame(u);
        if (embed) add({ url: embed.url, kind: "embed", referer: opts.pageUrl, description: `embedded ${embed.name} player` });
      }

      if (streamsFound()) {
        // Give the player a moment to request the rest (the master playlist arrives first, renditions after).
        streamSeenAt ??= Date.now();
        if (Date.now() - streamSeenAt > 2500) break;
      } else if (round >= 1) {
        // Nothing playing yet: press play.
        let clicks = 0;
        for (const frame of page.frames()) clicks += await clickPlayButtons(frame);
        if (!clickedPlayer && (clicks === 0 || round >= 3)) clickedPlayer = await clickLargestPlayer(page);
      }
      await sleep(1500, opts.signal);
      // Stop early when the only thing on the page is an embedded player (nothing will stream outside it).
      if (round >= 4 && !streamsFound() && found.size > 0) break;
    }

    const redirectedTo = redirected();
    if (redirectedTo) {
      opts.log("warn", `Browser: the site sent the browser to ${scrubUrlSecrets(redirectedTo)} instead of the page you pasted.`);
      return { candidates: [], pageTitle, loginWall: true, drm: false, redirectedTo };
    }

    const frames = await evalInFrames(page, () => Boolean((window as unknown as { __v2tDrm?: boolean }).__v2tDrm));
    const drm = licenseRequest || frames.some((f) => f.value);
    const candidates = [...found.values()]
      .filter((c) => !(c.kind === "hls" && c.master === false && [...found.values()].some((o) => o.kind === "hls" && o.master)))
      .sort((a, b) => {
        // Streams the page actually played beat embedded players that merely exist on it.
        if (KIND_RANK[a.kind] !== KIND_RANK[b.kind]) return KIND_RANK[a.kind] - KIND_RANK[b.kind];
        if (a.kind === "hls" && Boolean(a.master) !== Boolean(b.master)) return a.master ? -1 : 1;
        return a.order - b.order;
      })
      .map(({ url, kind, referer, description }) => ({ url, kind, referer, description }));
    const loginWall = candidates.length === 0 && (await looksLikeLoginPage(page, opts.pageUrl));

    for (const c of candidates.slice(0, 5)) opts.log("info", `Browser: found ${c.description}: ${scrubUrlSecrets(c.url)}`);
    if (candidates.length > 5) opts.log("info", `Browser: …and ${candidates.length - 5} more.`);
    return { candidates, pageTitle, loginWall, drm, redirectedTo: null };
  } catch (err) {
    if (opts.signal.aborted) throw abortError();
    throw err;
  } finally {
    opts.signal.removeEventListener("abort", onAbort);
    await browser.close().catch(() => undefined);
  }
}
