import { readSettings, validateSettingsInput, type SettingsInput } from "@/lib/settings";
import { modelChain, testModels } from "@/lib/gemini";
import { fail, json, readJsonBody, rejectCrossSite } from "@/lib/http";

/** Test the key (typed in the form or saved) against the main model and every fallback. */
export async function POST(req: Request) {
  const blocked = rejectCrossSite(req);
  if (blocked) return blocked;
  const body = (await readJsonBody<SettingsInput>(req)) ?? {};
  const v = validateSettingsInput({ apiKey: body.apiKey, model: body.model, fallbackModels: body.fallbackModels });
  if (!v.ok) return fail(v.error);
  const saved = await readSettings();
  const apiKey = v.value.apiKey ?? saved.apiKey;
  if (!apiKey) return fail("Enter an API key first.");
  const models = modelChain(v.value.model ?? saved.model, v.value.fallbackModels ?? saved.fallbackModels);
  return json(await testModels({ apiKey, apiBaseUrl: saved.apiBaseUrl }, models));
}
