import type {
  EnvironmentId,
  ReviewDraftCopy,
  ReviewDraftTarget,
  ReviewDraftTransferInput,
  ReviewDraftTransferResult,
} from "@ryco/contracts";
import { reviewTransferRevision, validateReviewDraftCopy } from "@ryco/shared/reviewDraftTransfer";
import { createStore } from "zustand/vanilla";
import { captureReviewedSendReadiness } from "../composer/sendReadiness.ts";
import {
  EMPTY_REVIEW_DRAFT,
  reviewDraftAccess,
  selectReviewDraft,
  toDraftReviewComment,
  whenReviewDraftsHydrated,
  type ReviewDraft,
  type ReviewDraftStore,
} from "./reviewDraftStore.ts";

type Operation = ReviewDraftTransferInput["action"]["kind"];
export type DraftTransferAction = Operation | "confirm" | "cancel" | "close" | "discard";
type Notice =
  | Exclude<ReviewDraftTransferResult["status"], "ok">
  | "empty"
  | "available"
  | "outdated"
  | "saved"
  | "loaded"
  | "removed"
  | "failed"
  | "changed"
  | "edited"
  | "busy"
  | "overwrite"
  | "replace"
  | "delete"
  | "discardLocal"
  | "discarded";

interface TransferState {
  readonly pending: boolean;
  readonly notice: Notice | null;
  readonly copy: ReviewDraftTransferResult["copy"];
  readonly checked: boolean;
  readonly confirming: boolean;
}

const INITIAL: TransferState = {
  pending: false,
  notice: null,
  copy: null,
  checked: false,
  confirming: false,
};

/** Recheck the platform's own connection and write authority before and after the call. */
export type TransferReviewDraft = (
  input: ReviewDraftTransferInput,
) => Promise<ReviewDraftTransferResult>;

/** Reuse the common send-readiness fence. An old generation cannot install a response. */
export function guardDraftTransfer(
  environmentId: EnvironmentId,
  readConnection: () => {
    readonly shellSnapshotReadiness: { readonly read: () => object | null };
    readonly sessionReadiness: { readonly read: () => boolean };
    readonly client: {
      readonly sourceControl: { readonly transferReviewDraft: TransferReviewDraft };
    };
  } | null,
  allowed: () => boolean,
): TransferReviewDraft {
  return async (input) => {
    const connection = readConnection();
    if (!connection?.sessionReadiness.read() || !allowed())
      throw new Error("Review is no longer available.");
    const check = captureReviewedSendReadiness(
      environmentId,
      readConnection,
      "Review connection changed.",
    );
    check();
    const reply = await connection.client.sourceControl.transferReviewDraft(input);
    check();
    if (!connection.sessionReadiness.read() || !allowed())
      throw new Error("Review access changed.");
    return reply;
  };
}

/** Field allowlist. No local ids, timestamps, host content or form metadata. */
function copyOf(draft: ReviewDraft): ReviewDraftCopy {
  return {
    summary: draft.summary,
    event: draft.event,
    comments: draft.comments.map((comment) => ({
      ...toDraftReviewComment(comment),
      headSha: comment.headSha,
    })),
  };
}

export function draftTransferActions(
  state: TransferState,
  hasDraft: boolean,
): DraftTransferAction[] {
  if (state.pending) return [];
  if (!state.notice) return ["inspect"];
  if (state.confirming) return ["confirm", "cancel"];
  const actions: DraftTransferAction[] = [];
  if (state.checked) {
    if (hasDraft) actions.push("save");
    if (state.copy?.current) actions.push("load");
    if (state.copy) actions.push("remove");
  }
  if (hasDraft) actions.push("discard");
  return [...actions, "inspect", "close"];
}

/**
 * One explicit handoff panel. Only metadata is read when it opens. The server
 * checks the exact version on every action, and a load also checks the local
 * snapshot again before changing a character. A late reply cannot revive a
 * dismissed panel, a previous selection or a cleared device.
 */
export function createDraftTransfer(
  store: ReviewDraftStore,
  key: string,
  target: ReviewDraftTarget,
) {
  const state = createStore<TransferState>()(() => INITIAL);
  const local = () => selectReviewDraft(store.getState(), key);
  let generation = 0;
  let confirmation: {
    kind: "save" | "load" | "remove" | "discard";
    draft: ReviewDraft;
    previous: TransferState;
  } | null = null;
  const reset = () => {
    generation++;
    confirmation = null;
    state.setState(INITIAL, true);
  };
  const showError = (notice: Notice) => state.setState({ ...INITIAL, notice });

  const act = async (action: DraftTransferAction, request: TransferReviewDraft) => {
    if (action === "close") return reset();
    if (reviewDraftAccess(store.getState(), key, target) !== "ready") return showError("stale");
    const before = state.getState();
    if (before.pending) return;
    const draft = local();
    const hasDraft = draft !== EMPTY_REVIEW_DRAFT;
    if (!draftTransferActions(before, hasDraft).includes(action)) return;
    let kind = action;
    if (kind === "cancel" || kind === "confirm") {
      const approval = confirmation;
      if (!approval) return;
      confirmation = null;
      if (kind === "cancel") return state.setState(approval.previous);
      if (draft !== approval.draft) return showError("changed");
      kind = approval.kind;
    } else if (
      kind === "remove" ||
      kind === "discard" ||
      (kind === "load" && hasDraft) ||
      (kind === "save" && before.copy)
    ) {
      confirmation = { kind, draft, previous: before };
      return state.setState({
        confirming: true,
        notice:
          kind === "remove"
            ? "delete"
            : kind === "discard"
              ? "discardLocal"
              : kind === "load"
                ? "replace"
                : "overwrite",
      });
    }

    if (kind === "discard") {
      store.getState().clear(key);
      return state.setState({ confirming: false, notice: "discarded" });
    }

    const version = before.copy?.version ?? null;
    let operation: ReviewDraftTransferInput["action"];
    if (kind === "save") {
      if (draft.receivedFor !== undefined && draft.receivedFor !== reviewTransferRevision(target))
        return showError("stale");
      const copy = copyOf(draft);
      const invalid = validateReviewDraftCopy(target, copy);
      if (invalid) return showError(invalid);
      operation = { kind, draft: copy, expectedVersion: version };
    } else if (kind === "inspect") {
      operation = { kind };
    } else {
      if (!version) return showError("conflict");
      operation = { kind, expectedVersion: version };
    }
    const token = ++generation;
    const purge = store.getState().purgeGeneration;
    state.setState({ pending: true, confirming: false, notice: "busy" });
    try {
      await whenReviewDraftsHydrated(store);
      if (token !== generation) return;
      if (purge !== store.getState().purgeGeneration) return reset();
      if (kind !== "inspect" && local() !== draft) return showError("changed");
      const reply = await request({ target, action: operation });
      if (token !== generation) return;
      if (purge !== store.getState().purgeGeneration) return reset();
      if (reply.status !== "ok") return showError(reply.status);
      const { copy } = reply;
      let notice: Notice = !copy ? "empty" : copy.current ? "available" : "outdated";
      if (kind === "load") {
        if (
          !reply.draft ||
          copy?.version !== version ||
          !copy?.current ||
          validateReviewDraftCopy(target, reply.draft)
        )
          return showError("invalid");
        if (local() !== draft) return showError("changed");
        store.getState().receive(key, target, reply.draft);
        notice = "loaded";
      } else if (kind === "save") {
        notice = local() === draft ? "saved" : "edited";
      } else if (kind === "remove") {
        notice = "removed";
      }
      if (token === generation) state.setState({ ...INITIAL, notice, checked: true, copy });
    } catch {
      // Transport diagnostics may contain provider text. Keep this surface generic.
      if (token === generation) showError("failed");
    }
  };
  return { state, act, reset };
}
