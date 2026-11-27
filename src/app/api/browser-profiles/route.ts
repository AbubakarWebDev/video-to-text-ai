import type { NextRequest } from "next/server";
import { listBrowserProfiles } from "@/lib/browser-profiles";
import { json } from "@/lib/http";
import { BROWSERS, type BrowserName } from "@/lib/types";

/** Profiles of the chosen browser (names only), so the New Job form can ask which one is logged in. */
export async function GET(req: NextRequest) {
  const browser = req.nextUrl.searchParams.get("browser") as BrowserName | null;
  if (!browser || !BROWSERS.includes(browser)) return json({ profiles: [] });
  return json({ profiles: await listBrowserProfiles(browser) });
}
