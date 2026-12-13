/**
 * One registry of memory a client can give back while nobody looks at it.
 *
 * Caches that only save a re-read or a re-derivation (highlighted code, file
 * previews, terminal views kept for a quick reattach) register a trim here;
 * {@link trimIdleMemoryCaches} runs every trim once nobody has looked at
 * the app for a while. Each owner keeps its own bounds for active use: a trim
 * only drops what the owner can transparently load or compute again, never
 * state that exists nowhere else.
 *
 * {@link installIdleMemoryTrim} trims once nobody has looked at the app for
 * {@link IDLE_MEMORY_TRIM_AWAY_DELAY_MS}.
 *
 * @module idleMemoryTrim
 */

import type { AppAttention } from "./perf/attention";

/** How long the app stays away before its caches are trimmed. */
export const IDLE_MEMORY_TRIM_AWAY_DELAY_MS = 3 * 60_000;

/** Drops what its owner can rebuild; runs synchronously. */
export type IdleMemoryTrim = () => void;

const trims = new Map<symbol, { readonly name: string; readonly trim: IdleMemoryTrim }>();

/**
 * Registers `trim` under `name` (diagnostics only; names may repeat). Returns
 * the unregistration, for owners whose cache lives shorter than the app.
 */
export function registerIdleMemoryTrim(name: string, trim: IdleMemoryTrim): () => void {
  const token = Symbol(name);
  trims.set(token, { name, trim });
  return () => {
    trims.delete(token);
  };
}

/**
 * Runs every registered trim, in registration order. A trim that throws does
 * not stop the others. Returns the names of the trims that ran and of the ones
 * that failed.
 */
export function trimIdleMemoryCaches(): {
  readonly trimmed: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<string>;
} {
  const trimmed: string[] = [];
  const failed: string[] = [];
  for (const { name, trim } of Array.from(trims.values())) {
    try {
      trim();
      trimmed.push(name);
    } catch (error) {
      failed.push(name);
      console.warn("Idle memory trim failed", {
        name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { trimmed, failed };
}

/** The names of the registered trims, in registration order (tests, diagnostics). */
export function listIdleMemoryTrims(): ReadonlyArray<string> {
  return Array.from(trims.values(), (entry) => entry.name);
}

/**
 * Trims once nobody has looked at the app (`lib/perf/attention.ts`: hidden, unfocused or
 * untouched) for `delayMs`; each such stretch trims at most once. Returns the uninstall.
 */
export function installIdleMemoryTrim(
  attention: Pick<AppAttention, "isAttentive" | "subscribe">,
  delayMs: number = IDLE_MEMORY_TRIM_AWAY_DELAY_MS,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const sync = (attentive: boolean) => {
    if (attentive) {
      cancel();
      return;
    }
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      if (!attention.isAttentive()) trimIdleMemoryCaches();
    }, delayMs);
  };
  const unsubscribe = attention.subscribe(sync);
  sync(attention.isAttentive());
  return () => {
    cancel();
    unsubscribe();
  };
}
