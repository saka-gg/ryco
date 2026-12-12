import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import { useTranslation } from "~/i18n";
import { getWsConnectionStatusForEnvironment } from "@ryco/client-runtime/rpc";
import {
  completeOfflinePatch,
  createOfflineReview,
  offlineReviewIdentity,
  sameOfflineReview,
  type OfflineReviewIdentity,
} from "@ryco/client-runtime/state/pull-request-review/offlineReview";
import { supersededOfflineReview } from "@ryco/client-runtime/state/pull-request-review/offlineReviewShelf";
import { WS_METHODS, type EnvironmentId } from "@ryco/contracts";
import { BookmarkIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isHostedHubMode } from "~/env";
import {
  readHostedRpcCapability,
  readHostedSessionGeneration,
  useHostedRpcCapability,
} from "~/hostedHub/capabilities";
import { readEnvironmentConnection } from "~/environments/runtime";
import { changeRequestActivityBinding, changeRequestDetailBinding } from "~/rpc/sourceControlAtoms";
import { usePullRequestSelection, usePullRequestsPage } from "../PullRequestsPageContext";
import type { PullRequestDiffFiles } from "../files/usePullRequestDiffFiles";
import {
  currentReviewStore,
  reviewStoreKey,
  subscribeReviewStores,
  type ReviewStore,
} from "./reviewStorage";

export default function OfflineReviewActions({ files }: { files: PullRequestDiffFiles }) {
  const key = useSyncExternalStore(subscribeReviewStores, reviewStoreKey);
  if (key === "[]") return null;
  return <SaveReview key={key} files={files} />;
}

const DIFF = WS_METHODS.sourceControlGetChangeRequestDiff;

function SaveReview({ files }: { files: PullRequestDiffFiles }) {
  const { model, repository, nav } = usePullRequestsPage();
  const { detail, activity, reference, number } = usePullRequestSelection();
  const { environmentId, cwd } = model;
  const capability = useHostedRpcCapability(DIFF, environmentId, { requireSnapshot: true });
  if (
    !environmentId ||
    !cwd ||
    !repository ||
    !capability.allowed ||
    repository.environmentId !== environmentId ||
    nav.search.commit ||
    !detail.data ||
    detail.error ||
    activity.error ||
    files.status !== "ready" ||
    files.isFetching ||
    files.error ||
    !files.rawPatch ||
    files.headSha !== detail.data.headSha
  )
    return null;
  const store = currentReviewStore(environmentId);
  if (!store) return null;
  const identity = offlineReviewIdentity(
    { environmentId: store.id, projectId: repository.projectId, cwd, number },
    detail.data,
    activity.data,
  );
  if (!identity) return null;
  return (
    <SaveAction
      key={JSON.stringify([identity, environmentId, reference])}
      store={store}
      identity={identity}
      environmentId={environmentId}
      reference={reference}
      busy={detail.isFetching || activity.isFetching}
      fileCount={files.files.length}
      patch={
        completeOfflinePatch(files.rawPatch, files.files.length, detail.data.changedFiles)
          ? files.rawPatch
          : null
      }
    />
  );
}

function liveCheck(id: EnvironmentId) {
  const generation = isHostedHubMode() ? readHostedSessionGeneration(id) : null;
  const connection = readEnvironmentConnection(id);
  const shell = connection?.sessionReadiness.read()
    ? connection.shellSnapshotReadiness.read()
    : null;
  return () =>
    !!connection &&
    shell !== null &&
    connection.sessionReadiness.read() &&
    shell === connection.shellSnapshotReadiness.read() &&
    readEnvironmentConnection(id) === connection &&
    (!isHostedHubMode() || generation === readHostedSessionGeneration(id)) &&
    getWsConnectionStatusForEnvironment(id).phase === "connected" &&
    readHostedRpcCapability(DIFF, id).allowed;
}

async function verify(
  environmentId: EnvironmentId,
  reference: string,
  identity: OfflineReviewIdentity,
) {
  const input = { environmentId, cwd: identity.cwd, reference };
  const [detail, activity] = await Promise.all([
    changeRequestDetailBinding.refreshAsync({ ...input, fullContent: true }),
    changeRequestActivityBinding.refreshAsync(input),
  ]);
  const checked =
    detail.error || activity.error
      ? null
      : offlineReviewIdentity(identity, detail.data, activity.data);
  return { checked, detail };
}

function SaveAction({
  store,
  identity: initialIdentity,
  environmentId,
  reference,
  patch,
  fileCount,
  busy,
}: {
  busy: boolean;
  store: ReviewStore;
  identity: OfflineReviewIdentity;
  environmentId: EnvironmentId;
  reference: string;
  patch: string | null;
  fileCount: number;
}) {
  const t = useTranslation(pullRequestsChangesMessages);
  const [message, setMessage] = useState<Awaited<ReturnType<typeof saveVerifiedPatch>> | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const active = useRef(false);
  // Keyed by the entire PR identity. Keep it stable while live queries refresh.
  const [identity] = useState(initialIdentity);
  useEffect(() => {
    active.current = true;
    const valid = liveCheck(environmentId);
    let disposed = false;
    const scope = currentReviewStore(environmentId);
    if (scope && valid())
      void scope
        .read()
        .then(async (rows) => {
          if (disposed || !valid()) return;
          if (!rows.some((row) => supersededOfflineReview(row, identity))) return;
          // A cached detail may be older than a patch another tab just saved.
          // Confirm the replacement live before conditionally dropping the old one.
          const { checked } = await verify(environmentId, reference, identity);
          if (!checked) return;
          for (const previous of rows) {
            if (disposed || !valid()) return;
            if (supersededOfflineReview(previous, checked))
              await scope.edit({ action: "remove", review: previous }, () => !disposed && valid());
          }
        })
        .catch(() => undefined);
    return () => {
      disposed = true;
      active.current = false;
    };
  }, [identity, environmentId, reference]);

  function save() {
    const connected = liveCheck(environmentId);
    const valid = () =>
      active.current && connected() && currentReviewStore(environmentId)?.key === store.key;
    if (!patch || busy || saving) return;
    if (!valid()) {
      setMessage("offline.failed");
      return;
    }
    setSaving(true);
    setMessage(null);
    void saveVerifiedPatch(environmentId, reference, identity, patch, fileCount, store, valid).then(
      (result) => {
        if (active.current) {
          setMessage(result);
          setSaving(false);
        }
      },
    );
  }
  if (!patch) return null;
  return (
    <div className="shrink-0 px-3 py-1 text-xs">
      <button
        type="button"
        className="flex items-center gap-2 py-1 text-muted-foreground hover:text-foreground"
        disabled={saving || busy}
        onClick={() => void save()}
      >
        <BookmarkIcon className="size-3.5" />
        {t(saving ? "offline.verifying" : "offline.save")}
      </button>
      {message && (
        <p role="status" className="text-muted-foreground">
          {t(message)}
        </p>
      )}
    </div>
  );
}

async function saveVerifiedPatch(
  environmentId: EnvironmentId,
  reference: string,
  identity: OfflineReviewIdentity,
  patch: string,
  fileCount: number,
  store: ReviewStore,
  valid: () => boolean,
): Promise<"offline.failed" | "offline.changed" | "offline.limit" | "offline.saved"> {
  try {
    const { checked, detail } = await verify(environmentId, reference, identity);
    if (!valid()) return "offline.failed";
    if (
      !detail.data ||
      !checked ||
      !sameOfflineReview(identity, checked) ||
      !completeOfflinePatch(patch, fileCount, detail.data.changedFiles)
    )
      return "offline.changed";
    const review = createOfflineReview(checked, detail.data.title, patch);
    if (!review) return "offline.limit";
    const ok = await store.edit({ action: "save", review }, valid);
    return ok && valid() ? "offline.saved" : "offline.failed";
  } catch {
    return "offline.failed";
  }
}
