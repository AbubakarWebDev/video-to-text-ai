import { SettingsForm } from "@/components/SettingsForm";
import { SystemCheck } from "@/components/SystemCheck";
import { Alert, PageHeader } from "@/components/ui";

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const welcome = (await searchParams).welcome === "1";
  return (
    <div className="mx-auto max-w-2xl space-y-7">
      <PageHeader
        title={welcome ? "Welcome — let's get you set up" : "Settings"}
        description={welcome ? "Two quick things and you're ready to transcribe." : "Gemini key, models and processing options."}
      />
      {welcome ? (
        <Alert kind="info" title="Getting started">
          1. Paste your free Gemini API key below and press <b>Save and continue</b>. 2. Make sure the System check at the
          bottom is all green.
        </Alert>
      ) : null}
      <SettingsForm welcome={welcome} />
      <SystemCheck />
    </div>
  );
}
