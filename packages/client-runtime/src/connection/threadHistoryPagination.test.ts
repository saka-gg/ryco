import {
  EnvironmentId,
  MessageId,
  OrchestrationThreadHistoryCursor,
  ThreadId,
  type OrchestrationGetThreadHistoryPageInput,
  type OrchestrationMessage,
  type OrchestrationThreadHistoryPage,
  type OrchestrationThreadHistoryPageInfo,
} from "@ryco/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createThreadHistoryPaginationController,
  isThreadHistoryAnchorMissing,
} from "./threadHistoryPagination.ts";

const scope = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
};
const cursor = OrchestrationThreadHistoryCursor.make("v1.cursor");
const page: OrchestrationThreadHistoryPage = {
  collection: "messages",
  snapshotSequence: 2,
  items: [],
  page: { oldestCursor: cursor, newestCursor: cursor, hasMoreBefore: false },
};

describe("thread history pagination", () => {
  it("coalesces identical cursor requests and applies the page once", async () => {
    const request = vi.fn(async () => page);
    const apply = vi.fn();
    const controller = createThreadHistoryPaginationController({
      request,
      apply,
      setRequestState: vi.fn(),
    });
    controller.beginSnapshot(scope);
    const input = {
      scope,
      collection: "messages" as const,
      page: { oldestCursor: cursor, newestCursor: cursor, hasMoreBefore: true },
      limit: 50,
    };

    await Promise.all([controller.loadBefore(input), controller.loadBefore(input)]);

    expect(request).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("clears the loading state of loads an invalidation drops, and of no others", async () => {
    let resolveRequest: ((value: OrchestrationThreadHistoryPage) => void) | undefined;
    const request = vi.fn(
      () =>
        new Promise<OrchestrationThreadHistoryPage>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    const setRequestState = vi.fn();
    const controller = createThreadHistoryPaginationController({
      request,
      apply: vi.fn(),
      setRequestState,
    });
    controller.beginSnapshot(scope);
    const pending = controller.loadBefore({
      scope,
      collection: "messages",
      page: { oldestCursor: cursor, newestCursor: cursor, hasMoreBefore: true },
      limit: 50,
    });
    expect(setRequestState).toHaveBeenLastCalledWith(
      expect.objectContaining({ collection: "messages", status: "loading" }),
    );
    // The thread's subscription goes while the page loads; its body stays and
    // a later subscription may resume it, which resends no window to clear this.
    controller.invalidate(scope);
    expect(setRequestState).toHaveBeenLastCalledWith({
      ...scope,
      collection: "messages",
      status: "idle",
      cursor: null,
      error: null,
    });
    resolveRequest?.(page);
    await pending;
    setRequestState.mockClear();
    controller.invalidate(scope);
    expect(setRequestState).not.toHaveBeenCalled();
  });

  it("ignores a page that resolves after a newer snapshot generation", async () => {
    let resolveRequest: ((value: OrchestrationThreadHistoryPage) => void) | undefined;
    const request = vi.fn(
      () =>
        new Promise<OrchestrationThreadHistoryPage>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    const apply = vi.fn();
    const controller = createThreadHistoryPaginationController({
      request,
      apply,
      setRequestState: vi.fn(),
    });
    controller.beginSnapshot(scope);
    const pending = controller.loadAroundMessage({
      scope,
      anchorId: MessageId.make("message-1"),
      limit: 50,
    });
    controller.beginSnapshot(scope);
    resolveRequest?.(page);

    await expect(pending).resolves.toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "clears a dropped connection's loading state and never joins its page on reconnect (snapshot: %s)",
    async (snapshot) => {
      const old = Promise.withResolvers<OrchestrationThreadHistoryPage>();
      const fresh = Promise.withResolvers<OrchestrationThreadHistoryPage>();
      const request = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
      const apply = vi.fn();
      const setRequestState = vi.fn();
      const controller = createThreadHistoryPaginationController({
        request,
        apply,
        setRequestState,
      });
      const read = () =>
        controller.loadBefore({
          scope,
          collection: "messages",
          page: { ...page.page, hasMoreBefore: true },
          limit: 50,
        });
      if (snapshot) controller.beginSnapshot(scope);
      const pending = read();
      controller.clearEnvironment(scope.environmentId);
      expect(setRequestState).toHaveBeenLastCalledWith(
        expect.objectContaining({ ...scope, status: "idle" }),
      );
      if (snapshot) controller.beginSnapshot(scope);
      const replacement = read();
      expect(request).toHaveBeenCalledTimes(2);
      old.resolve(page);
      await expect(pending).resolves.toBeNull();
      expect(apply).not.toHaveBeenCalled();
      expect(setRequestState).toHaveBeenLastCalledWith(
        expect.objectContaining({ ...scope, status: "loading" }),
      );
      fresh.resolve(page);
      await expect(replacement).resolves.toBe(page);
      expect(apply).toHaveBeenCalledOnce();
    },
  );

  it("records request failures without clearing loaded state", async () => {
    const setRequestState = vi.fn();
    const controller = createThreadHistoryPaginationController({
      request: vi.fn(async () => {
        throw new Error("offline");
      }),
      apply: vi.fn(),
      setRequestState,
    });
    controller.beginSnapshot(scope);

    await expect(
      controller.loadAroundMessage({
        scope,
        anchorId: MessageId.make("message-1"),
        limit: 50,
      }),
    ).rejects.toThrow("offline");
    expect(setRequestState).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "error", error: "offline" }),
    );
  });

  it("drops an in-flight recovery when a new connection has already delivered a window", async () => {
    const recovering = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const applyRecovery = vi.fn();
    const controller = createThreadHistoryPaginationController({
      request: vi.fn(async () => {
        throw { _tag: "OrchestrationThreadHistoryError", reason: "stale-cursor" };
      }),
      apply: vi.fn(),
      setRequestState: vi.fn(),
      recoverStale: async (_scope, isCurrent) => {
        recovering.resolve();
        await release.promise;
        if (isCurrent()) applyRecovery();
      },
    });
    controller.beginSnapshot(scope);
    const pending = controller.loadBefore({
      scope,
      collection: "messages",
      page: { ...page.page, hasMoreBefore: true },
      limit: 50,
    });
    await recovering.promise;
    controller.clearEnvironment(scope.environmentId);
    const generation = controller.beginSnapshot(scope);
    release.resolve();
    await expect(pending).resolves.toBeNull();
    expect(applyRecovery).not.toHaveBeenCalled();
    expect(controller.isCurrent(scope, generation)).toBe(true);
  });

  it("resnapshots instead of exposing a stale cursor gap", async () => {
    const recoverStale = vi.fn(async () => undefined);
    const setRequestState = vi.fn();
    const controller = createThreadHistoryPaginationController({
      request: vi.fn(async () => {
        throw { _tag: "OrchestrationThreadHistoryError", reason: "stale-cursor" };
      }),
      apply: vi.fn(),
      setRequestState,
      recoverStale,
    });
    controller.beginSnapshot(scope);

    await expect(
      controller.loadBefore({
        scope,
        collection: "messages",
        page: { oldestCursor: cursor, newestCursor: cursor, hasMoreBefore: true },
        limit: 50,
      }),
    ).resolves.toBeNull();
    expect(recoverStale).toHaveBeenCalledWith(scope, expect.any(Function));
    expect(setRequestState).not.toHaveBeenCalledWith(expect.objectContaining({ status: "error" }));
  });

  it("tells a missing message from a load that failed", () => {
    const historyError = (reason: string) => ({ _tag: "OrchestrationThreadHistoryError", reason });
    expect(isThreadHistoryAnchorMissing(historyError("stale-cursor"))).toBe(true);
    expect(isThreadHistoryAnchorMissing(historyError("thread-not-found"))).toBe(true);
    expect(isThreadHistoryAnchorMissing(historyError("invalid-cursor"))).toBe(false);
    expect(isThreadHistoryAnchorMissing(new Error("socket closed"))).toBe(false);
    expect(
      isThreadHistoryAnchorMissing({
        _tag: "OrchestrationGetSnapshotError",
        reason: "stale-cursor",
      }),
    ).toBe(false);
    expect(isThreadHistoryAnchorMissing(undefined)).toBe(false);
  });

  it.each(["stale-cursor", "thread-not-found"])(
    "reports a message that is gone (%s) instead of resnapshotting or failing the loader",
    async (reason) => {
      const recoverStale = vi.fn(async () => undefined);
      const setRequestState = vi.fn();
      const missingAnchor = { _tag: "OrchestrationThreadHistoryError", reason };
      const controller = createThreadHistoryPaginationController({
        request: vi.fn(async () => {
          throw missingAnchor;
        }),
        apply: vi.fn(),
        setRequestState,
        recoverStale,
      });
      controller.beginSnapshot(scope);

      // A reveal or quote jump settles on this rejection; a resnapshot resolved null instead.
      await expect(
        controller.loadAroundMessage({
          scope,
          anchorId: MessageId.make("message-deleted"),
          limit: 101,
        }),
      ).rejects.toBe(missingAnchor);
      expect(recoverStale).not.toHaveBeenCalled();
      // Loading older messages did not fail, so the timeline shows no error.
      expect(setRequestState).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "idle", cursor: null, error: null }),
      );
      expect(setRequestState).not.toHaveBeenCalledWith(
        expect.objectContaining({ status: "error" }),
      );
    },
  );

  describe("overlapping reads of one cursor", () => {
    const at = (depth: number) => OrchestrationThreadHistoryCursor.make(`v1.${depth}`);
    const info = (depth: number, total = 300): OrchestrationThreadHistoryPageInfo => ({
      oldestCursor: at(depth),
      newestCursor: at(0),
      hasMoreBefore: depth < total,
    });
    const pageOf = (from: number, count: number, total = 300): OrchestrationThreadHistoryPage => ({
      collection: "messages",
      snapshotSequence: 2,
      items: Array.from({ length: count }, (_, index): OrchestrationMessage => ({
        id: MessageId.make(`message-${from + index}`),
        role: "assistant",
        text: "",
        turnId: null,
        streaming: false,
        createdAt: "2026-12-19T00:00:00.000Z",
        updatedAt: "2026-12-19T00:00:00.000Z",
      })),
      page: info(from + count, total),
    });
    function setup() {
      const answers: Array<{
        readonly limit: number;
        readonly resolve: (page: OrchestrationThreadHistoryPage) => void;
      }> = [];
      const request = vi.fn(
        (_environmentId: EnvironmentId, input: OrchestrationGetThreadHistoryPageInput) =>
          new Promise<OrchestrationThreadHistoryPage>((resolve) => {
            answers.push({ limit: input.limit, resolve });
          }),
      );
      // The page state the store ends up with: the last page applied.
      let frontier = info(0);
      const apply = vi.fn((_environmentId: unknown, _threadId: unknown, applied) => {
        frontier = (applied as OrchestrationThreadHistoryPage).page;
      });
      const controller = createThreadHistoryPaginationController({
        request,
        apply,
        setRequestState: vi.fn(),
      });
      controller.beginSnapshot(scope, {
        messages: info(0),
        proposedPlans: { ...info(0), hasMoreBefore: false },
        activities: { ...info(0), hasMoreBefore: false },
        checkpoints: { ...info(0), hasMoreBefore: false },
      });
      return { controller, request, answers, apply, frontier: () => frontier };
    }

    it.each([
      ["deeper first", [1, 0]],
      ["shallower first", [0, 1]],
    ] as const)("never moves the frontier back (%s)", async (_order, answerOrder) => {
      const { controller, request, answers, frontier } = setup();
      // A background read and a scroll ask for the same cursor with different limits.
      const background = controller.loadBefore({
        scope,
        collection: "messages",
        page: info(0),
        limit: 40,
        priority: "speculative",
      });
      const scroll = controller.loadBefore({
        scope,
        collection: "messages",
        page: info(0),
        limit: 100,
      });
      expect(answers.map((answer) => answer.limit)).toEqual([40, 100]);
      for (const index of answerOrder) {
        const answer = answers[index]!;
        answer.resolve(pageOf(0, answer.limit));
        await vi.waitFor(() => expect(request).toHaveBeenCalled());
        await Promise.resolve();
      }
      await Promise.all([background, scroll]);
      expect(frontier()).toEqual(info(100));
      // The next scroll continues from row 100, not from row 40.
      void controller.loadBefore({ scope, collection: "messages", page: frontier(), limit: 100 });
      expect(answers.at(-1)?.limit).toBe(100);
      expect(request).toHaveBeenLastCalledWith(
        scope.environmentId,
        expect.objectContaining({ mode: { kind: "before", cursor: at(100) } }),
      );
    });

    it("lets a page that ends the thread's history through at the same depth", async () => {
      const { controller, answers, frontier } = setup();
      const first = controller.loadBefore({
        scope,
        collection: "messages",
        page: info(0),
        limit: 20,
      });
      answers[0]!.resolve(pageOf(0, 20, 20));
      await first;
      expect(frontier()).toEqual(info(20, 20));
      expect(frontier().hasMoreBefore).toBe(false);
    });

    it("joins a speculative read to a deeper scroll of the same cursor already in flight", async () => {
      const { controller, request, answers, apply } = setup();
      const scroll = controller.loadBefore({
        scope,
        collection: "messages",
        page: info(0),
        limit: 100,
      });
      const background = controller.loadBefore({
        scope,
        collection: "messages",
        page: info(0),
        limit: 40,
        priority: "speculative",
      });
      // The scroll goes at once; the background read waits for it.
      expect(request).toHaveBeenCalledTimes(1);
      answers[0]!.resolve(pageOf(0, 100));
      await scroll;
      await background;
      // The scroll already reached past the 40 rows it wanted.
      expect(request).toHaveBeenCalledTimes(1);
      expect(apply).toHaveBeenCalledTimes(1);
    });

    it("drops speculative reads not yet sent when cancelled, and lets the one on the wire land", async () => {
      const { controller, request, answers, frontier } = setup();
      const background = controller.loadBefore({
        scope,
        collection: "messages",
        page: info(0),
        limit: 120,
        priority: "speculative",
      });
      expect(answers.map((answer) => answer.limit)).toEqual([40]);
      controller.cancelSpeculative(scope);
      // It settles with what it read by then: nothing yet.
      await expect(background).resolves.toBeNull();
      answers[0]!.resolve(pageOf(0, 40));
      await vi.waitFor(() => expect(frontier()).toEqual(info(40)));
      expect(request).toHaveBeenCalledTimes(1);
      expect(frontier()).toEqual(info(40));
    });

    it("keeps paging after reads that found no connection", async () => {
      let offline = true;
      const request = vi.fn(
        async (_environmentId: EnvironmentId, _input: OrchestrationGetThreadHistoryPageInput) =>
          pageOf(0, 40),
      );
      const setRequestState = vi.fn();
      const controller = createThreadHistoryPaginationController({
        // Without a client, the request throws before any promise exists.
        request: (environmentId: EnvironmentId, input: OrchestrationGetThreadHistoryPageInput) => {
          if (offline) throw new Error("no connection");
          return request(environmentId, input);
        },
        apply: vi.fn(),
        setRequestState,
      });
      controller.beginSnapshot(scope);
      expect(() =>
        controller.loadBefore({ scope, collection: "messages", page: info(0), limit: 100 }),
      ).toThrow("no connection");
      await expect(
        controller.loadBefore({
          scope,
          collection: "messages",
          page: info(0),
          limit: 30,
          priority: "speculative",
        }),
      ).resolves.toBeNull();
      // Nothing was left marked loading.
      expect(setRequestState).not.toHaveBeenCalled();
      offline = false;
      await controller.loadBefore({
        scope,
        collection: "messages",
        page: info(0),
        limit: 30,
        priority: "speculative",
      });
      expect(request).toHaveBeenCalledTimes(1);
    });

    it("waits for foreground demand outside the controller", async () => {
      let busy = true;
      const request = vi.fn(async () => pageOf(0, 40));
      const controller = createThreadHistoryPaginationController({
        request,
        apply: vi.fn(),
        setRequestState: vi.fn(),
        isForegroundBusy: () => busy,
      });
      controller.beginSnapshot(scope);
      const background = controller.loadBefore({
        scope,
        collection: "messages",
        page: info(0),
        limit: 40,
        priority: "speculative",
      });
      expect(request).not.toHaveBeenCalled();
      busy = false;
      controller.resumeSpeculative();
      await background;
      expect(request).toHaveBeenCalledTimes(1);
    });
  });
});
