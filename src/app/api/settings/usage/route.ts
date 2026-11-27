import { readSettings } from "@/lib/settings";
import { modelChain } from "@/lib/gemini";
import { usageReport } from "@/lib/quota";
import { json } from "@/lib/http";

/** Requests this app sent to each model today (Pacific quota day) and which are used up. */
export async function GET() {
  const s = await readSettings();
  return json(await usageReport(modelChain(s.model, s.fallbackModels)));
}
