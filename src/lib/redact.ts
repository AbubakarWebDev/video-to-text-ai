import "server-only";

const g = globalThis as unknown as { __v2tSecrets?: Set<string> };

/** Register a secret (e.g. the API key) so it is scrubbed from every log line and error. */
export function registerSecret(secret: string): void {
  if (!secret || secret.length < 8) return;
  g.__v2tSecrets ??= new Set();
  g.__v2tSecrets.add(secret);
}

// Google API keys look like "AIza" + 35 chars.
const GOOGLE_KEY_RE = /AIza[0-9A-Za-z_\-]{30,}/g;

export function redact(text: string): string {
  let out = text.replace(GOOGLE_KEY_RE, "[redacted-key]");
  for (const s of g.__v2tSecrets ?? []) out = out.split(s).join("[redacted]");
  return out;
}
