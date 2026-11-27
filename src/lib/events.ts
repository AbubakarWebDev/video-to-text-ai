import "server-only";
import { EventEmitter } from "node:events";
import type { JobEvent } from "./types";

// One emitter per Node process, kept on globalThis so dev hot-reloads don't create a second one.
const g = globalThis as unknown as { __v2tBus?: EventEmitter };
function bus(): EventEmitter {
  if (!g.__v2tBus) {
    g.__v2tBus = new EventEmitter();
    g.__v2tBus.setMaxListeners(0);
  }
  return g.__v2tBus;
}

export function publish(jobId: string, event: JobEvent): void {
  bus().emit(`job:${jobId}`, event);
}

export function subscribe(jobId: string, fn: (e: JobEvent) => void): () => void {
  const name = `job:${jobId}`;
  bus().on(name, fn);
  return () => bus().off(name, fn);
}
