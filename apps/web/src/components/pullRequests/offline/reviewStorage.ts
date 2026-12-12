import {
  REVIEW_LOCK,
  notifyReviews,
  reviewShelfName,
  savedReviewGrants,
  subscribeReviewCopies,
} from "~/hostedHub/reviewCachePolicy";
import { type EnvironmentId } from "@ryco/contracts";
import {
  offlineReviewKey,
  type OfflineReview,
} from "@ryco/client-runtime/state/pull-request-review/offlineReview";
import {
  editReviewShelf,
  readReviewShelf,
  type ReviewChange,
} from "@ryco/client-runtime/state/pull-request-review/offlineReviewShelf";
import { isHostedHubMode } from "~/env";
import { readPrimaryEnvironmentDescriptor } from "~/environments/primary";
import {
  hostedReviewAccount,
  readHostedReadCache,
  subscribeHostedReadCache,
} from "~/hostedHub/readCache";
import { hostedHubStore } from "~/hostedHub/state";
import { getHostedReadVault } from "~/persistence/hostedReadVault";
import {
  readDesktopThreadContentCacheEnabled,
  readDesktopWorkspaceState,
  subscribeDesktopThreadContentCacheEnabled,
  subscribeDesktopWorkspaceState,
} from "~/platform/desktopWorkspace";

export interface ReviewStore {
  readonly key: string;
  readonly id: EnvironmentId;
  readonly label: string;
  readonly read: () => Promise<readonly OfflineReview[]>;
  readonly edit: (change: ReviewChange, stillCurrent?: () => boolean) => Promise<boolean>;
}
export const reviewStoreKey = () =>
  JSON.stringify(reviewStores().map(({ key, label }) => [key, label]));

export function subscribeReviewStores(refresh: () => void) {
  let key = reviewStoreKey();
  function permissionChanged() {
    const next = reviewStoreKey();
    if (key === next) return;
    key = next;
    refresh();
  }
  const cleanups = isHostedHubMode()
    ? [subscribeHostedReadCache(permissionChanged), hostedHubStore.subscribe(permissionChanged)]
    : [
        subscribeDesktopWorkspaceState(permissionChanged),
        subscribeDesktopThreadContentCacheEnabled(permissionChanged),
      ];
  const stopCopies = subscribeReviewCopies(refresh);
  return () => {
    for (const stop of cleanups) stop();
    stopCopies();
  };
}

export function browserReviewStore(id: EnvironmentId, label: string): ReviewStore | null {
  const account = hostedReviewAccount(id);
  const boundNode = () =>
    readHostedReadCache().nodes.find((entry) => entry.environmentId === id)?.nodeId;
  const nodeId = boundNode();
  if (!account || !nodeId) return null;
  const name = reviewShelfName(id, nodeId);
  const current = () => hostedReviewAccount(id) === account && boundNode() === nodeId;
  return {
    key: JSON.stringify(["browser", account.epoch, id, nodeId]),
    id,
    label,
    async read() {
      if (!current()) return [];
      const vault = getHostedReadVault();
      const value = await vault.read(account, name);
      if (value === null || !(await savedReviewGrants(account)).has(name) || !current()) return [];
      const rows = readReviewShelf(value, id);
      if ((Array.isArray(value) && rows.length === value.length) || !navigator.locks) return rows;
      // Trim expired copies under the same lock as saves, so a newer save
      // between the initial read and cleanup cannot be removed.
      return navigator.locks.request(REVIEW_LOCK, async () => {
        if (!(await savedReviewGrants(account)).has(name) || !current()) return [];
        const fresh = await vault.read(account, name);
        if (!current() || fresh === null) return [];
        const live = readReviewShelf(fresh, id);
        if (!live.length) await vault.remove(account, name);
        else if (!Array.isArray(fresh) || live.length !== fresh.length)
          await vault.write(account, name, live);
        return current() ? live : [];
      });
    },
    async edit(change, stillCurrent = () => true) {
      if (!current() || !navigator.locks || !stillCurrent()) return false;
      // Serialize read-modify-write across tabs. The vault also checks the
      // account epoch in the same transaction that commits the ciphertext.
      const saved = await navigator.locks.request(REVIEW_LOCK, async () => {
        if (!current() || !stillCurrent() || !(await savedReviewGrants(account)).has(name))
          return false;
        const vault = getHostedReadVault();
        const rows = editReviewShelf(await vault.read(account, name), id, change);
        if (!current() || !stillCurrent() || !rows) return false;
        if (!rows.length) await vault.remove(account, name);
        else await vault.write(account, name, rows);
        if (!current()) {
          await vault.remove(account, name);
          return false;
        }
        const check = readReviewShelf(await vault.read(account, name), id);
        const row = check.find(
          (entry) => offlineReviewKey(entry) === offlineReviewKey(change.review),
        );
        return (
          current() && (change.action === "save" ? row?.savedAt === change.review.savedAt : !row)
        );
      });
      if (saved) notifyReviews();
      return saved;
    },
  };
}

function desktopReviewStore(id: EnvironmentId): ReviewStore | null {
  const api = window.desktopBridge;
  const get = api?.getDesktopOfflineReviews;
  const edit = api?.editDesktopOfflineReview;
  const workspace = readDesktopWorkspaceState();
  const account = workspace.accountId;
  const node = workspace.machines.find((machine) => machine.environmentId === id);
  const nodeId = node?.nodeId;
  if (
    !get ||
    !edit ||
    !readDesktopThreadContentCacheEnabled() ||
    !account ||
    !nodeId ||
    workspace.status !== "ready" ||
    !node?.canReadMetadata ||
    !node.canReadSavedReviews
  )
    return null;
  const key = JSON.stringify(["desktop", account, id, node.nodeId]);
  const current = () => desktopReviewStore(id)?.key === key;
  return {
    key,
    id,
    label: node.label,
    async read() {
      if (!current()) return [];
      const value = await get(id, account, nodeId);
      return current() ? readReviewShelf(value, id) : [];
    },
    async edit(change, stillCurrent = () => true) {
      if (!current() || !stillCurrent()) return false;
      const ok = await edit(id, account, nodeId, change);
      if (!current() || !ok) return false;
      notifyReviews();
      return true;
    },
  };
}

export function reviewStores(): ReviewStore[] {
  if (isHostedHubMode()) {
    return readHostedReadCache().nodes.flatMap(
      (node) => browserReviewStore(node.environmentId, node.label) ?? [],
    );
  }
  if (!window.desktopBridge?.getDesktopOfflineReviews) return [];
  return readDesktopWorkspaceState().machines.flatMap(
    (machine) => desktopReviewStore(machine.environmentId) ?? [],
  );
}

export function currentReviewStore(environmentId: EnvironmentId) {
  const local =
    !isHostedHubMode() &&
    window.desktopBridge &&
    environmentId === readPrimaryEnvironmentDescriptor()?.environmentId
      ? readDesktopWorkspaceState().localEnvironmentId
      : null;
  return reviewStores().find((store) => store.id === (local ?? environmentId));
}
