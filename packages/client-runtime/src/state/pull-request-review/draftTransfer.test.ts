import {
  EnvironmentId,
  ProjectId,
  type ReviewDraftCopy,
  type ReviewDraftTarget,
  type ReviewDraftTransferResult,
} from "@ryco/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reviewTransferRevision } from "@ryco/shared/reviewDraftTransfer";
import {
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
} from "../../rpc/wsConnectionState.ts";
import {
  createDraftTransfer,
  draftTransferActions,
  guardDraftTransfer,
  type TransferReviewDraft,
} from "./draftTransfer.ts";
import {
  buildSubmitReviewInput,
  createReviewDraftStore,
  decodePersistedReviewDrafts,
  reviewDraftKey,
  reviewDraftAccess,
  selectScopedReviewDraft,
  selectReviewDraft,
} from "./reviewDraftStore.ts";

const target: ReviewDraftTarget = {
  projectId: ProjectId.make("app"),
  cwd: "/repo",
  number: 42,
  viewer: "octo",
  provider: "github",
  url: "https://example.invalid/team/app/pull/42",
  headSha: "abc1234",
  baseSha: "bcd2345",
  baseRefName: "main",
};
const key = reviewDraftKey({ environmentId: "env", ...target });
const copy = { version: "version-1", savedAt: 123, comments: 1, current: true };
const draft: ReviewDraftCopy = {
  summary: "Review only",
  event: "request_changes",
  comments: [
    {
      path: "app.ts",
      subjectType: "line",
      line: 32,
      side: "right",
      startLine: 28,
      startSide: "right",
      body: "Use a stronger type",
      headSha: target.headSha,
    },
  ],
};
const available = { status: "ok", copy } as const;
const loaded = { ...available, draft };

describe("review transfer connection readiness", () => {
  afterEach(resetWsConnectionStateForTests);
  it.each(["ready", "resume", "suspended", "permission", "disconnected"])(
    "checks authority across %s",
    async (change) => {
      const environmentId = EnvironmentId.make("env");
      recordWsConnectionOpened({ environmentId });
      let shell: object = {};
      let ready = true;
      let allowed = true;
      const deferred = Promise.withResolvers<ReviewDraftTransferResult>();
      const transferReviewDraft = vi
        .fn<TransferReviewDraft>()
        .mockReturnValueOnce(deferred.promise);
      const connection = {
        environmentId,
        sessionReadiness: { read: () => ready },
        shellSnapshotReadiness: { read: () => shell },
        client: { sourceControl: { transferReviewDraft } },
      };
      let current: typeof connection | null = connection;
      const request = guardDraftTransfer(
        environmentId,
        () => current,
        () => allowed,
      );
      const input = { target, action: { kind: "load" as const, expectedVersion: copy.version } };
      const loading = request(input);
      expect(transferReviewDraft).toHaveBeenCalledOnce();
      if (change === "resume") shell = {};
      if (change === "suspended") ready = false;
      if (change === "permission") allowed = false;
      if (change === "disconnected") current = null;
      deferred.resolve(loaded);
      if (change === "ready") await expect(loading).resolves.toEqual(loaded);
      else await expect(loading).rejects.toThrow();
      ready = false;
      await expect(request(input)).rejects.toThrow();
      expect(transferReviewDraft).toHaveBeenCalledOnce();
    },
  );
});

function setup() {
  const store = createReviewDraftStore({ now: () => 123, createId: () => "local-id" });
  const read = () => selectReviewDraft(store.getState(), key);
  const session = createDraftTransfer(store, key, target);
  const get = session.state.getState;
  const setSummary = (summary: string) => store.getState().setSummary(key, summary, target);
  const actions = () => draftTransferActions(get(), !!store.getState().draftsByKey[key]);
  return { store, read, session, get, setSummary, actions };
}

describe("review draft handoff", () => {
  it.each(["local", "imported"])(
    "hides %s drafts and refuses edits, sends and transfers under a different identity",
    async (source) => {
      const { store, read } = setup();
      const state = store.getState();
      if (source === "local") {
        state.setSummary(key, draft.summary, target);
        state.addComment(key, draft.comments[0]!, target);
      } else state.receive(key, target, draft);
      const original = read();
      const snapshot = { draftsByKey: decodePersistedReviewDrafts(store.getState()) };
      expect(reviewDraftAccess(snapshot, key, target)).toBe("ready");
      for (const other of [
        null,
        { ...target, viewer: "other" },
        { ...target, viewerId: "different-account" },
        { ...target, projectId: ProjectId.make("other") },
        { ...target, url: "https://other.invalid" },
      ]) {
        expect(reviewDraftAccess(snapshot, key, other)).toBe("hidden");
        expect(selectScopedReviewDraft(snapshot, key, other).summary).toBe("");
        state.setSummary(key, "overwritten", other);
        state.setEvent(key, "approve", other);
        state.addComment(key, draft.comments[0]!, other);
        state.removeComment(key, original.comments[0]!.id, other);
        state.clearSubmitted(
          key,
          { commentIds: [], summary: draft.summary, event: "comment" },
          other,
        );
        expect(read()).toBe(original);
        expect(
          buildSubmitReviewInput(read(), {
            cwd: target.cwd,
            reference: "42",
            headSha: target.headSha,
            transferTarget: other,
          }),
        ).toMatchObject({ ok: false, reason: "transfer" });
        if (!other) continue;
        state.adopt(key, other);
        state.receive(key, other, { ...draft, summary: "wrong" });
        const request = vi.fn<TransferReviewDraft>();
        const session = createDraftTransfer(store, key, other);
        await session.act("inspect", request);
        await session.act("save", request);
        expect(request).not.toHaveBeenCalled();
        expect(read()).toBe(original);
      }
    },
  );

  it("keeps an older draft read-only until explicitly adopted", async () => {
    const { store, read, session } = setup();
    store.getState().setSummary(key, "legacy");
    expect(reviewDraftAccess(store.getState(), key, target)).toBe("legacy");
    const request = vi.fn<TransferReviewDraft>().mockResolvedValue({ status: "ok", copy: null });
    await session.act("inspect", request);
    expect(request).not.toHaveBeenCalled();
    expect(
      buildSubmitReviewInput(read(), {
        cwd: target.cwd,
        reference: "42",
        headSha: target.headSha,
        draftTarget: target,
      }),
    ).toMatchObject({ ok: false });
    store.getState().setSummary(key, "replacement", target);
    expect(read().summary).toBe("legacy");
    store.getState().adopt(key, target);
    expect(reviewDraftAccess(store.getState(), key, target)).toBe("ready");
    await session.act("inspect", request);
    await session.act("save", request);
    expect(request).toHaveBeenLastCalledWith({
      target,
      action: {
        kind: "save",
        expectedVersion: null,
        draft: { summary: "legacy", event: null, comments: [] },
      },
    });
  });

  it("keeps edits to a pending line comment if the previous body was accepted", () => {
    const { store, read } = setup();
    store.getState().receive(key, target, draft);
    const before = read();
    const id = before.comments[0]!.id;
    store.getState().updateComment(key, id, { body: "New wording" }, target);
    store.getState().clearSubmitted(
      key,
      {
        commentIds: [id],
        comments: before.comments,
        summary: before.summary,
        event: "request_changes",
      },
      target,
    );
    expect(read().comments[0]?.body).toBe("New wording");
  });

  it("only sends the local draft after checking the machine and explicitly saving", async () => {
    const { store, session, get, actions } = setup();
    const request = vi
      .fn<TransferReviewDraft>()
      .mockResolvedValueOnce({ status: "ok", copy: null })
      .mockResolvedValueOnce(available);
    store.getState().setSummary(key, draft.summary, target);
    store.getState().setEvent(key, draft.event, target);
    store.getState().addComment(key, draft.comments[0]!, target);
    await session.act("save", request);
    expect(request).not.toHaveBeenCalled();
    expect(actions()).toEqual(["inspect"]);
    await session.act("inspect", request);
    expect(request).toHaveBeenLastCalledWith({ target, action: { kind: "inspect" } });
    expect(actions()).toContain("save");
    await session.act("save", request);
    expect(request).toHaveBeenLastCalledWith({
      target,
      action: { kind: "save", expectedVersion: null, draft },
    });
    expect(get().notice).toBe("saved");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("preserves comment ranges and verdict, assigns local ids, and pins subsequent submission", async () => {
    const { read, session, get } = setup();
    const request = vi
      .fn<TransferReviewDraft>()
      .mockResolvedValueOnce(available)
      .mockResolvedValueOnce(loaded);
    await session.act("inspect", request);
    await session.act("load", request);
    expect(request).toHaveBeenLastCalledWith({
      target,
      action: { kind: "load", expectedVersion: copy.version },
    });
    expect(get().notice).toBe("loaded");
    expect(read()).toMatchObject({ ...draft, receivedFor: reviewTransferRevision(target) });
    expect(read().comments[0]?.id).toBe("local-id");
    const persisted = decodePersistedReviewDrafts({ draftsByKey: { [key]: read() } })[key]!;
    const submit = { cwd: target.cwd, reference: "42", headSha: target.headSha };
    for (const change of [
      { baseRefName: "other" },
      { viewer: "other" },
      { headSha: "other" },
      { baseSha: "other" },
      { url: "other" },
    ]) {
      expect(
        buildSubmitReviewInput(persisted, { ...submit, transferTarget: { ...target, ...change } }),
      ).toMatchObject({ ok: false, reason: "transfer" });
    }
    expect(buildSubmitReviewInput(persisted, submit)).toMatchObject({
      ok: false,
      reason: "transfer",
    });
    expect(buildSubmitReviewInput(persisted, { ...submit, transferTarget: target })).toMatchObject({
      ok: true,
      input: {
        transferTarget: target,
        comments: [{ line: 32, startLine: 28, body: "Use a stronger type" }],
      },
    });
  });

  it("requires separate confirmation for local replacement, remote replacement and removal", async () => {
    const { read, session, setSummary, actions, get } = setup();
    setSummary("keep");
    const request = vi.fn<TransferReviewDraft>().mockResolvedValue(available);
    await session.act("inspect", request);
    for (const action of ["save", "load", "discard", "remove"] as const) {
      await session.act(action, request);
      expect(actions()).toEqual(["confirm", "cancel"]);
      await session.act("cancel", request);
      expect(request).toHaveBeenCalledTimes(1);
      expect(read().summary).toBe("keep");
    }
    await session.act("save", request);
    request.mockResolvedValueOnce({ status: "conflict", copy: null });
    await session.act("confirm", request);
    expect(request).toHaveBeenLastCalledWith({
      target,
      action: {
        kind: "save",
        expectedVersion: copy.version,
        draft: { summary: "keep", event: null, comments: [] },
      },
    });
    expect(get().notice).toBe("conflict");
    expect(actions()).not.toContain("save");
    expect(read().summary).toBe("keep");
  });

  it("does not overwrite a new edit made after the confirmation prompt", async () => {
    const { session, setSummary, read, get } = setup();
    const request = vi.fn<TransferReviewDraft>().mockResolvedValue(available);
    setSummary("before");
    await session.act("inspect", request);
    await session.act("load", request);
    setSummary("after");
    await session.act("confirm", request);
    expect(read().summary).toBe("after");
    expect(get().notice).toBe("changed");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(["edit", "close", "navigate", "forget", "empty-forget", "clear-all"])(
    "fences late loads across %s",
    async (change) => {
      const { session, setSummary, read, store } = setup();
      if (change === "forget") setSummary("to forget");
      const delayed = Promise.withResolvers<ReviewDraftTransferResult>();
      const request = vi
        .fn<TransferReviewDraft>()
        .mockResolvedValueOnce(available)
        .mockReturnValueOnce(delayed.promise);
      await session.act("inspect", request);
      const loading = session.act("load", request);
      const pending = change === "forget" ? session.act("confirm", request) : loading;
      await Promise.resolve();
      await session.act("load", request);
      expect(request).toHaveBeenCalledTimes(2);
      if (change === "edit") setSummary("newer");
      if (change === "close") await session.act("close", request);
      if (change === "navigate") session.reset();
      if (change === "forget" || change === "empty-forget")
        store.getState().clearEnvironment("env");
      if (change === "clear-all") store.getState().clearAll();
      delayed.resolve(loaded);
      await pending;
      expect(read().summary).toBe(change === "edit" ? "newer" : "");
      expect(read().comments).toHaveLength(0);
    },
  );

  it("rejects a response with the wrong version or a mismatched anchor", async () => {
    for (const result of [
      { ...loaded, copy: { ...copy, version: "wrong" } },
      { ...loaded, draft: { ...draft, comments: [{ ...draft.comments[0]!, headSha: "other" }] } },
    ]) {
      const { session, read, get } = setup();
      const request = vi
        .fn<TransferReviewDraft>()
        .mockResolvedValueOnce(available)
        .mockResolvedValueOnce(result);
      await session.act("inspect", request);
      await session.act("load", request);
      expect(get().notice).toBe("invalid");
      expect(read().summary).toBe("");
    }
  });

  it("allows removing an obsolete node copy without loading it or clearing local edits", async () => {
    const { session, actions, setSummary, read } = setup();
    const request = vi
      .fn<TransferReviewDraft>()
      .mockResolvedValueOnce({ status: "ok", copy: { ...copy, current: false } })
      .mockResolvedValueOnce({ status: "ok", copy: null });
    setSummary("stay");
    await session.act("inspect", request);
    expect(actions()).not.toContain("load");
    await session.act("remove", request);
    await session.act("confirm", request);
    expect(request).toHaveBeenLastCalledWith({
      target,
      action: { kind: "remove", expectedVersion: copy.version },
    });
    expect(read().summary).toBe("stay");
    expect(actions()).not.toContain("remove");
  });
});
