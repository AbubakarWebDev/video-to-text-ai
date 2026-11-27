import type { NextRequest } from "next/server";
import { checkTools } from "@/lib/system";
import { json } from "@/lib/http";

export async function GET(req: NextRequest) {
  const refresh = req.nextUrl.searchParams.get("refresh") === "1";
  return json({ platform: process.platform, tools: await checkTools(refresh) });
}
