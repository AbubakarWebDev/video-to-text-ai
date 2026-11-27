# Video → Text

A local web app that turns long videos (mostly Urdu mixed with English, 3–5 hours is fine) into a
**timestamped transcript**, a **summary**, and a **Q&A chat**, using Google Gemini.
You do everything in the browser. There are no `.env` files to edit.

## Setup (once)

1. Install **Node.js 20+** from https://nodejs.org.
2. In PowerShell, install the helper tools. You can skip this step: the app's **Settings → System check** shows these same commands.
   ```powershell
   winget install --id Gyan.FFmpeg -e        # ffmpeg + ffprobe
   winget install --id yt-dlp.yt-dlp -e      # downloads from links
   winget install --id DenoLand.Deno -e      # recommended: yt-dlp needs it for YouTube
   ```
   Google Chrome or Microsoft Edge should also be installed (Edge comes with Windows). The app uses it, hidden in the
   background, to find the video on pages yt-dlp can't read by itself, such as a Skool lesson.
3. In this folder:
   ```powershell
   npm install
   npm run dev
   ```
4. Open http://127.0.0.1:3000. The first screen asks for your Gemini API key
   (free at https://aistudio.google.com/apikey). Press **Test key**, then **Save settings**.

After `npm run dev`, everything else happens in the browser. If you install a tool while the app
is running, press **Re-check**. You don't need to restart.

## Using it

- **New job → Link**: paste the link of the post or page with the video: YouTube, Loom, Vimeo, Instagram, TikTok,
  Facebook, a Skool classroom lesson, or most other pages. The app first asks yt-dlp. If yt-dlp doesn't recognise the
  link, the app opens the page in a hidden Chrome/Edge, presses play, and picks up the video the page loads (a stream
  such as `.m3u8`, a video file, or an embedded YouTube/Vimeo/Loom/Wistia player). The log shows what it found.
  A direct `.m3u8` link still works too. Videos protected with DRM (encryption) can't be downloaded; use Upload for those.
- **New job → Upload**: drag in a video or audio file. Multi-GB files are streamed straight to disk.
- **Login for private sites** (e.g. a Skool classroom): let yt-dlp and the hidden browser use your browser's cookies.
  With Chrome, Edge or Brave, pick the **profile** you're logged in with (the last-used one is preselected). If the site
  redirects away from the pasted page (Skool sends visitors who aren't logged in to the community's About page), the job
  stops with a login message instead of downloading the wrong video. Cookie sources: your browser (**Firefox works best on Windows**;
  Chrome/Edge usually fail because of app-bound encryption and file locks), or upload a `cookies.txt` exported with the
  "Get cookies.txt LOCALLY" extension. The cookies file is deleted as soon as the job finishes.
- **Job page**: live progress (Downloading → Extracting audio → Transcribing chunk X of N → Summarizing → Ready),
  a live log, and rate-limit countdowns. **Cancel** stops a running job. **Resume** continues from the finished chunks,
  even after a PC restart.
- When the job is ready:
  - **Summary**: rendered as formatted text.
  - **Transcript**: right-to-left Nastaliq text with search. Click any timestamp to play the audio from that point.
  - **Chat**: ask in English or Urdu. Answers cite timestamps and come only from the transcript.
  - **Downloads**: `transcript.md` / `summary.md` buttons, plus **Copy transcript** for pasting into NotebookLM.

## How it works

```
src/lib/
  download.ts   yt-dlp (links, .m3u8, cookies)
  resolve.ts    headless Chrome/Edge (playwright-core): finds the stream / embedded player on pages yt-dlp can't read
  cookies.ts    cookies.txt parsing; exports the chosen browser's cookies (via yt-dlp) for the headless browser
  audio.ts      ffmpeg → mono 16 kHz 32 kbps MP3 chunks (default 30 min), ffprobe for exact offsets
  gemini.ts     upload chunk → transcribe (streamed) → delete upload; retry/backoff that honours 429 retryDelay
  prompts.ts    transcription / translation / summary / chat prompts
  transcript.ts shifts chunk-relative [HH:MM:SS] stamps to full-video time, builds transcript.md
  worker.ts     in-process job queue (one job at a time), resumable step pipeline
  jobs.ts       job.json / log / chat storage under ./data, live events
  system.ts     finds ffmpeg/yt-dlp/deno (PATH + registry PATH + winget Links folder)
src/app/api/…   settings, system check, jobs, SSE progress stream, streaming upload, chat (streamed)
```

Each job lives in `./data/<jobId>/`: `job.json` (status), `log.jsonl`, `chunks/chunk_NNN.mp3|.txt`,
`transcript.md`, `transcript.en.md` (if translated), `summary.md`, `chat.json`. Settings are in `./data/settings.json`.
There's no database: delete a job folder (or use **Delete** in the app) to remove it.

## Privacy & safety

- The server only listens on `127.0.0.1`, and requests from other websites are rejected.
- The API key stays in `data/settings.json`. The browser only ever sees a masked version, and the key is scrubbed from logs.
- Audio chunks uploaded to Gemini are deleted right after use. If the app was closed mid-chunk, the next run cleans them up
  (Gemini also expires uploads after 48 h).
- By default the downloaded/uploaded video is deleted once audio is extracted; the small audio chunks stay so
  timestamps can be played back. You can change this in Settings.

## Tips

- **Fallback models** (Settings): each Gemini model has its own free daily quota. When the main model's quota is used up,
  it's overloaded (503), or the name doesn't exist, the app moves on to the next fallback automatically. Used-up models
  are skipped until the quota resets at midnight Pacific time; overloaded ones go to the back of the line for 10 minutes.
  The log and `transcript.md` say which model did the work, and Settings shows today's successful requests per model.
- If every model is used up, the job stops with a message. Press **Resume** after the reset; finished chunks are kept.
- **Using less quota without losing quality:** each chunk is one request, so 45–60 min chunks halve the requests
  compared with 30 min (shorten them only if the log warns about cut-off text). Turn on translation only when you need
  it, because it adds one request per chunk. For lots of Q&A, use **Copy transcript** and NotebookLM. In-app chat
  resends the whole transcript with every question.
- If a dense talk gets cut off ("hit Gemini's output limit" in the log), set a shorter chunk length (e.g. 15 min) before
  starting the job.
- Advanced: `data/settings.json` also accepts `"apiBaseUrl"` to point the app at a different Gemini-compatible endpoint
  (used for offline testing).
