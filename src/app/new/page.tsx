import { redirect } from "next/navigation";
import { connection } from "next/server";
import { readSettings } from "@/lib/settings";
import { NewJobForm } from "@/components/NewJobForm";
import { PageHeader } from "@/components/ui";

export default async function NewJobPage({ searchParams }: PageProps<"/new">) {
  await connection();
  if (!(await readSettings()).apiKey) redirect("/settings?welcome=1");
  const mode = (await searchParams).mode === "upload" ? "upload" : "link";
  return (
    <div className="mx-auto max-w-2xl space-y-7">
      <PageHeader title="New job" description="Add a video — we'll transcribe it, summarize it and set up a chat." />
      <NewJobForm initialMode={mode} />
    </div>
  );
}
