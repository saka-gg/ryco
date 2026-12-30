import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";
import type { EnvironmentId } from "@ryco/contracts";

import type { NodeAcquire } from "./acquireNode.ts";
import type { AcquiredNode } from "@ryco/client-runtime/state/nodes";

const translator = () => i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);

export const errorText = (cause: unknown, fallback: string): string =>
  cause instanceof Error && cause.message.trim().length > 0 ? cause.message : fallback;

export interface KeyedRead<Value> {
  readonly data: Value | null;
  readonly error: string | null;
}

const NOTHING = { data: null, error: null } as const;

/**
 * One answer at a time, read once per key. Asking with another key drops what the older one
 * brings, asking with the same key gives what is known, and `again` reads the same key anew.
 * Nothing is asked while nobody looks.
 */
export function createKeyedRead<Value>(isLookedAt: () => boolean, changed: () => void) {
  let current: { readonly key: string; answer: KeyedRead<Value> } | null = null;
  return {
    read: (key: string | null, run: () => Promise<Value>): KeyedRead<Value> => {
      if (key === null || !isLookedAt()) {
        current = null;
        return NOTHING;
      }
      if (current?.key === key) return current.answer;
      const asked: { readonly key: string; answer: KeyedRead<Value> } = { key, answer: NOTHING };
      current = asked;
      const settle = (answer: KeyedRead<Value>) => {
        if (current !== asked) return;
        asked.answer = answer;
        changed();
      };
      run().then(
        (data) => settle({ data, error: null }),
        (cause: unknown) =>
          settle({ data: null, error: errorText(cause, translator()("copy.couldNotRead")) }),
      );
      return NOTHING;
    },
    again: (): void => {
      if (current?.answer.error == null) return;
      current = null;
      changed();
    },
    drop: (): void => {
      current = null;
    },
  };
}

export interface HeldNode {
  readonly status: "idle" | "holding" | "held" | "failed";
  readonly transport: AcquiredNode["transport"] | null;
  readonly error: string | null;
}

const IDLE: HeldNode = { status: "idle", transport: null, error: null };
const HOLDING: HeldNode = { status: "holding", transport: null, error: null };

/** Keeps the connection of one machine at a time while somebody looks at what is read from it. */
export function createNodeHold(
  acquire: NodeAcquire["acquire"],
  isLookedAt: () => boolean,
  changed: () => void,
) {
  let current: { readonly id: EnvironmentId; state: HeldNode; end(): void } | null = null;
  const hold = (wanted: EnvironmentId | null): HeldNode => {
    const environmentId = isLookedAt() ? wanted : null;
    if (current !== null && current.id === environmentId) return current.state;
    current?.end();
    current = null;
    if (environmentId === null) return IDLE;
    const controller = new AbortController();
    let release: (() => void) | null = null;
    const held = {
      id: environmentId,
      state: HOLDING,
      end: () => {
        controller.abort();
        release?.();
      },
    };
    current = held;
    acquire(environmentId, { purpose: "follow", signal: controller.signal }).then(
      (node) => {
        if (controller.signal.aborted) return node.release();
        release = node.release;
        held.state = { status: "held", transport: node.transport, error: null };
        changed();
      },
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        held.state = {
          status: "failed",
          transport: null,
          error: errorText(cause, translator()("copy.couldNotConnect")),
        };
        changed();
      },
    );
    return HOLDING;
  };
  return {
    hold,
    /** Tries a machine that could not be reached once more. */
    again: (): void => {
      if (current?.state.status !== "failed") return;
      current = null;
      changed();
    },
    release: (): void => {
      hold(null);
    },
  };
}
