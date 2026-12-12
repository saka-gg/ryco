import { getHostedReadVault, type ReadVaultAccount } from "../persistence/hostedReadVault";

export const REVIEW_LOCK = "ryco-review-shelf-v1";
export const reviewShelfName = (id: string, nodeId: string) =>
  JSON.stringify(["review-shelf-v1", id, nodeId]);
const eventName = "ryco:offline-reviews-changed";
let updates: BroadcastChannel | undefined;
let listeners = 0;

// Both ordinary edits and a grant disappearing must refresh already open copies.
// No identities, revision details or source text are sent to any other view.
export function notifyReviews() {
  window.dispatchEvent(new Event(eventName));
  try {
    const channel = updates ?? new BroadcastChannel(eventName);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel only accepts a message and is same-origin.
    channel.postMessage(null);
    if (!updates) channel.close();
  } catch {
    /* Cross-tab notifications can be unavailable in private browsing. */
  }
}

export function subscribeReviewCopies(refresh: () => void) {
  if (++listeners === 1 && typeof BroadcastChannel !== "undefined") {
    try {
      updates = new BroadcastChannel(eventName);
      updates.onmessage = () => window.dispatchEvent(new Event(eventName));
    } catch {
      /* The same-tab signal still works. */
    }
  }
  const visible = () => {
    if (!document.hidden) refresh();
  };
  window.addEventListener(eventName, refresh);
  document.addEventListener("visibilitychange", visible);
  return () => {
    if (--listeners === 0) {
      updates?.close();
      updates = undefined;
    }
    window.removeEventListener(eventName, refresh);
    document.removeEventListener("visibilitychange", visible);
  };
}

type NodeGrant = {
  readonly environmentId: string;
  readonly nodeId: string;
  readonly reviews?: boolean;
};
function authorizedShelves(nodes: readonly NodeGrant[]) {
  return new Set(
    nodes.flatMap((n) =>
      n?.reviews === true && typeof n.environmentId === "string" && typeof n.nodeId === "string"
        ? [reviewShelfName(n.environmentId, n.nodeId)]
        : [],
    ),
  );
}

export async function savedReviewGrants(owner: ReadVaultAccount) {
  const index = await getHostedReadVault().read(owner, "catalog");
  return authorizedShelves(
    index && typeof index === "object" && "nodes" in index && Array.isArray(index.nodes)
      ? index.nodes.slice(0, 16)
      : [],
  );
}

/** The durable catalog fences late saves by other tabs for this same account.
 * Re-read the on-disk grants inside the edit lock, even on a cold startup where
 * the in-memory directory may already exclude a previously authorized node. */
export async function writeReviewCatalog(
  owner: ReadVaultAccount,
  nodes: readonly NodeGrant[],
  current: () => boolean,
) {
  const commit = async () => {
    const previous = await savedReviewGrants(owner);
    if (!current()) return false;
    const vault = getHostedReadVault();
    const next = authorizedShelves(nodes);
    const removed = Array.from(previous).filter((name) => !next.has(name));
    await vault.write(owner, "catalog", { nodes });
    if (removed.length) {
      await Promise.all(removed.map((name) => vault.remove(owner, name)));
      notifyReviews();
    }
    return true;
  };
  return window.navigator?.locks ? window.navigator.locks.request(REVIEW_LOCK, commit) : commit();
}
