import { createJob, listJobs, log } from "@/lib/jobs";
import { readSettings } from "@/lib/settings";
import { enqueue } from "@/lib/worker";
import { validateNewJob, MAX_COOKIES_BYTES } from "@/lib/validate";
import { fail, json, readJsonBody, rejectCrossSite } from "@/lib/http";
import { isChromium, listBrowserProfiles } from "@/lib/browser-profiles";

export async function GET() {
  return json(await listJobs());
}

export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const settings = await readSettings();
  if (!settings.apiKey) return fail("Add your Gemini API key in Settings first.", 409);

  const body = await readJsonBody<unknown>(req, MAX_COOKIES_BYTES + 64 * 1024);
  const v = validateNewJob(body);
  if (!v.ok) return fail(v.error);
  const input = v.value;

  // Chrome/Edge/Brave: take the login from the chosen profile, or the one used last (not always "Default").
  let profileLabel = "";
  if (isChromium(input.cookiesBrowser)) {
    const profiles = await listBrowserProfiles(input.cookiesBrowser);
    const chosen = input.cookiesProfile
      ? profiles.find((p) => p.id === input.cookiesProfile)
      : (profiles.find((p) => p.lastUsed) ?? null);
    if (input.cookiesProfile && !chosen) return fail("That browser profile wasn't found. Pick it again from the list.");
    input.cookiesProfile = chosen?.id ?? null;
    if (chosen) profileLabel = ` (profile “${chosen.name}”)`;
  }

  const title = input.title || (input.source.kind === "upload" ? input.source.fileName.replace(/\.[^.]+$/, "") : "");
  const job = await createJob({
    title,
    source: input.source,
    translate: input.translate,
    cookiesBrowser: input.cookiesBrowser,
    cookiesProfile: input.cookiesProfile,
    cookiesTxt: input.cookiesTxt,
    referer: input.referer,
    fullVideo: input.fullVideo,
    model: settings.model,
    chunkMinutes: settings.chunkMinutes,
  });
  log(job.id, "info", `Job created (${input.source.kind === "link" ? "link" : "upload"}).`);
  if (input.cookiesTxt) log(job.id, "info", "Using the uploaded cookies.txt (it is deleted when the job finishes).");
  else if (input.cookiesBrowser !== "none") log(job.id, "info", `Using cookies from ${input.cookiesBrowser}${profileLabel}.`);
  if (input.fullVideo) log(job.id, "info", "The full video will also be downloaded (up to 1080p).");

  // Uploads start once the file has arrived (PUT /api/jobs/[id]/upload).
  if (input.source.kind === "link") await enqueue(job.id);
  return json({ id: job.id }, 201);
}
