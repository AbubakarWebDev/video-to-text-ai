import "server-only";

/**
 * Process-wide worker state. Lives on globalThis so it survives dev hot-reloads,
 * and so every route handler sees the same queue.
 */
export interface Runtime {
  queue: string[];
  running: { id: string; controller: AbortController } | null;
  uploads: Set<string>;
}

const g = globalThis as unknown as { __v2tRuntime?: Runtime };

export function runtime(): Runtime {
  g.__v2tRuntime ??= { queue: [], running: null, uploads: new Set() };
  return g.__v2tRuntime;
}

export function isActive(id: string): boolean {
  const r = runtime();
  return r.running?.id === id || r.queue.includes(id) || r.uploads.has(id);
}
