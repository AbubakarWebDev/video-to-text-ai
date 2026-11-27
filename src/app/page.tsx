import { redirect } from "next/navigation";
import { connection } from "next/server";
import { readSettings } from "@/lib/settings";
import { JobList } from "@/components/JobList";

export default async function Home() {
  await connection(); // always read the current settings, never a build-time snapshot
  if (!(await readSettings()).apiKey) redirect("/settings?welcome=1");
  return <JobList />;
}
