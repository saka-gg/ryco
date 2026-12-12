import { EnvironmentId, ProjectId, ThreadId } from "@ryco/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { scopeProjectRef, scopeThreadRef } from "../../scoped.ts";
import { createComposerDraftStore, DraftId } from "./draftStore.ts";
import type { ComposerDraftStorage } from "./draftSplitStorage.ts";
import {
  claimBootstrapRollbackDeletion,
  resetThreadBootstrapSendsForTest,
  trackThreadBootstrapSend,
} from "./threadBootstrapSends.ts";

const environmentId = EnvironmentId.make("environment");
const projectRef = scopeProjectRef(environmentId, ProjectId.make("project"));
const threadId = ThreadId.make("draft-thread");
const threadRef = scopeThreadRef(environmentId, threadId);
const draftId = DraftId.make("draft");

function makeStorage(): ComposerDraftStorage {
  const values = new Map<string, string>();
  return {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => void values.set(name, value),
    removeItem: (name) => void values.delete(name),
    keys: () => values.keys(),
    releaseAttachments: () => undefined,
  };
}

/** A draft whose first send the server answered with `thread.created`: promoting. */
function makePromotingDraft() {
  const bundle = createComposerDraftStore({
    storage: makeStorage(),
    flushStorage: () => undefined,
    revokePreviewUrl: () => undefined,
    hydrateImages: () => [],
    readPersistedAttachmentIds: () => [],
  });
  const store = () => bundle.useComposerDraftStore.getState();
  store().setProjectDraftThreadId(projectRef, draftId, { threadId });
  bundle.markPromotedDraftThreadByRef(threadRef);
  expect(store().getDraftThreadByRef(threadRef)?.promotedTo).toEqual(threadRef);
  return {
    bundle,
    store,
    restorePrompt: (prompt: string) => store().setPrompt(draftId, prompt),
    prompt: () => store().draftsByThreadKey[draftId]?.prompt,
  };
}

/**
 * The draft's thread-creating turn start (as `commitSendTurnDispatch` runs
 * it). On failure the node has created the thread, failed to start the turn,
 * deleted the thread again and rejects the send (`dispatchBootstrapTurnStart`).
 * `onTurnStart` runs while the send is in flight: where a deletion that
 * arrives before the rejection lands.
 */
function sendFirstMessage(
  outcome: "fails" | "succeeds",
  onTurnStart: () => void = () => undefined,
): Promise<void> {
  return trackThreadBootstrapSend(threadId, async () => {
    onTurnStart();
    if (outcome === "fails") throw new Error("Provider failed to start.");
  });
}

afterEach(() => {
  resetThreadBootstrapSendsForTest();
});

describe("a draft's failed first send", () => {
  it("keeps the draft when the rollback deletion arrives before the rejection", async () => {
    const draft = makePromotingDraft();

    await expect(
      sendFirstMessage("fails", () => draft.bundle.clearDeletedThreadDraftByRef(threadRef)),
    ).rejects.toThrow("Provider failed to start.");
    draft.restorePrompt("hello");

    const session = draft.store().getDraftThreadByRef(threadRef);
    expect(session).not.toBeNull();
    expect(session?.promotedTo).toBeNull();
    expect(draft.store().getDraftThreadByProjectRef(projectRef)?.threadId).toBe(threadId);
    expect(draft.prompt()).toBe("hello");
  });

  it("keeps the draft and its restored prompt when the rejection arrives first", async () => {
    const draft = makePromotingDraft();

    await expect(sendFirstMessage("fails")).rejects.toThrow();
    draft.restorePrompt("hello");
    draft.bundle.clearDeletedThreadDraftByRef(threadRef);

    expect(draft.store().getDraftThreadByRef(threadRef)?.promotedTo).toBeNull();
    expect(draft.store().getDraftThreadByProjectRef(projectRef)?.threadId).toBe(threadId);
    expect(draft.prompt()).toBe("hello");

    // The rollback is consumed: a later deletion of that id is a real one.
    draft.bundle.clearDeletedThreadDraftByRef(threadRef);
    expect(draft.store().getDraftThreadByRef(threadRef)).toBeNull();
  });
});

describe("a real thread deletion", () => {
  it("clears a promoting draft whose first send succeeded", async () => {
    const draft = makePromotingDraft();
    await sendFirstMessage("succeeds");

    draft.bundle.clearDeletedThreadDraftByRef(threadRef);

    expect(draft.store().getDraftThreadByRef(threadRef)).toBeNull();
  });

  it("clears a promoting draft that never sent from this client", () => {
    const draft = makePromotingDraft();
    draft.restorePrompt("unsent");

    draft.bundle.clearDeletedThreadDraftByRef(threadRef);

    expect(draft.store().getDraftThreadByRef(threadRef)).toBeNull();
    expect(draft.prompt()).toBeUndefined();
  });

  it("forgets a failed send once its thread started (the promotion finalized)", async () => {
    await expect(sendFirstMessage("fails")).rejects.toThrow();
    // A transport failure can hide a send that went through: the thread starts.
    const draft = makePromotingDraft();
    draft.bundle.finalizePromotedDraftThreadByRef(threadRef);

    expect(claimBootstrapRollbackDeletion(threadId)).toBe(false);
  });
});
