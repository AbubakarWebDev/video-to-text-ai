import { readSettings } from "@/lib/settings";
import { listGenerationModels } from "@/lib/gemini";
import { redact } from "@/lib/redact";
import { fail, json } from "@/lib/http";

/** Models the saved key can use (suggestions for the model fields). Uses no generation quota. */
export async function GET() {
  const s = await readSettings();
  if (!s.apiKey) return fail("Save an API key first.", 409);
  try {
    return json(await listGenerationModels({ apiKey: s.apiKey, apiBaseUrl: s.apiBaseUrl }));
  } catch (err) {
    return fail(redact(`Could not list models: ${err instanceof Error ? err.message : String(err)}`), 502);
  }
}
