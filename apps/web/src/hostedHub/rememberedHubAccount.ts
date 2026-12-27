import { useSyncExternalStore } from "react";

import type { HostedHubNode } from "./types";

/**
 * The desktop app's last look at its Hub account: the handle and the devices.
 *
 * Main restores its session with the Hub after the window is up, or not at all
 * without a network. Until then the app would look signed out, and home would
 * appear and vanish at every launch. Display only: nothing connects from it,
 * and signing out forgets it.
 */
export interface RememberedHubAccount {
  readonly accountId: string;
  /** What the app calls the account: `@name`, or its display name. */
  readonly handle: string | null;
  readonly nodes: ReadonlyArray<HostedHubNode>;
}

const STORAGE_KEY = "ryco:hub-account:v1";
const listeners = new Set<() => void>();
let remembered: RememberedHubAccount | null | undefined;

function isRemembered(value: unknown): value is RememberedHubAccount {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Partial<RememberedHubAccount>;
  return (
    typeof record.accountId === "string" &&
    (record.handle === null || typeof record.handle === "string") &&
    Array.isArray(record.nodes) &&
    record.nodes.every(
      (node) =>
        typeof node?.id === "string" &&
        typeof node.environmentId === "string" &&
        typeof node.label === "string" &&
        typeof node.presence?.online === "boolean",
    )
  );
}

export function readRememberedHubAccount(): RememberedHubAccount | null {
  if (remembered === undefined) {
    try {
      const stored: unknown = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) ?? "null");
      remembered = isRemembered(stored) ? stored : null;
    } catch {
      remembered = null;
    }
  }
  return remembered;
}

function write(next: RememberedHubAccount | null): void {
  remembered = next;
  try {
    if (next === null) globalThis.localStorage.removeItem(STORAGE_KEY);
    else globalThis.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Kept for this window only.
  }
  for (const listener of Array.from(listeners)) listener();
}

export function rememberHubAccount(
  accountId: string,
  patch: Partial<Omit<RememberedHubAccount, "accountId">>,
): void {
  const current = readRememberedHubAccount();
  const kept = current?.accountId === accountId ? current : { accountId, handle: null, nodes: [] };
  write({ ...kept, ...patch });
}

export function forgetHubAccount(): void {
  if (readRememberedHubAccount() !== null) write(null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useRememberedHubAccount(): RememberedHubAccount | null {
  return useSyncExternalStore(subscribe, readRememberedHubAccount);
}
