import { readSettings, saveSettings, toPublic, validateSettingsInput, type SettingsInput } from "@/lib/settings";
import { fail, json, readJsonBody, rejectCrossSite } from "@/lib/http";

export async function GET() {
  return json(toPublic(await readSettings()));
}

/** Save settings. An empty apiKey keeps the saved one; the key is never sent back (only a mask). */
export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const body = await readJsonBody<SettingsInput>(req);
  if (!body) return fail("Invalid request.");
  const v = validateSettingsInput(body);
  if (!v.ok) return fail(v.error);
  if (!v.value.apiKey && !(await readSettings()).apiKey) return fail("Please enter your Gemini API key.");
  return json(toPublic(await saveSettings(v.value)));
}
