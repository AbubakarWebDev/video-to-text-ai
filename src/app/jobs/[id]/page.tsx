import { notFound } from "next/navigation";
import { getJob } from "@/lib/jobs";
import { JobView } from "@/components/JobView";

export default async function JobPage({ params }: PageProps<"/jobs/[id]">) {
  const { id } = await params;
  const job = await getJob(id);
  if (!job) notFound();
  return <JobView id={job.id} />;
}
