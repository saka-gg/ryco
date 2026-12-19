import type {
  VcsStatusLocalResult,
  VcsStatusRemoteResult,
  VcsStatusStreamEvent,
} from "@ryco/contracts";
import { PROJECT_COPY_WS_METHODS, WS_METHODS } from "@ryco/contracts";
import { AGENT_CONTROL_WS_METHODS } from "@ryco/contracts/agent-control-constants";
import { GitManagerError } from "@ryco/contracts/git";
import { Effect, Stream } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("./wsTransport.ts", () => ({
  WsTransport: class WsTransport {
    dispose = vi.fn(async () => undefined);
    reconnect = vi.fn(async () => undefined);
    request = vi.fn();
    requestStream = vi.fn();
    subscribe = vi.fn(() => () => undefined);
  },
}));

import { createWsRpcClient } from "./wsRpcClient.ts";
import { type WsTransport } from "./wsTransport.ts";

const baseLocalStatus: VcsStatusLocalResult = {
  isRepo: true,
  hasPrimaryRemote: true,
  isDefaultRef: false,
  refName: "feature/demo",
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
};

const baseRemoteStatus: VcsStatusRemoteResult = {
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};

/** A fake transport whose first-use domain groups (`domainRpcGroups.ts`) share its wire. */
function withDomainGroups<T extends object>(transport: T): T & { withClient: () => T } {
  return Object.assign(transport, { withClient: () => transport });
}

describe("wsRpcClient", () => {
  it("bounds guarded terminal RPC waits without replaying the write", async () => {
    vi.useFakeTimers();
    try {
      const wire = vi.fn(() => Effect.never);
      const transport = {
        request: (invoke: (client: unknown) => Effect.Effect<unknown>) =>
          Effect.runPromise(invoke({ [WS_METHODS.terminalWrite]: wire })),
      };
      const client = createWsRpcClient(transport as unknown as WsTransport);
      const result = expect(
        client.terminal.write({
          threadId: "synthetic-thread",
          terminalId: "new-pane",
          data: "\x1b[200~printf 'a'\x1b[201~",
          guard: {
            inputEpoch: "process",
            outputCursor: { generation: "server", sequence: 1 },
            cwd: "/synthetic/workspace",
            worktreePath: null,
          },
        }),
      ).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(10_000);
      await result;
      expect(wire).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("calls the source-control merge wire method", async () => {
    const mergeWireMethod = vi.fn(() => Effect.succeed({ outcome: "enqueued" as const }));
    const transport = {
      dispose: vi.fn(async () => undefined),
      isHeartbeatFresh: vi.fn(() => true),
      reconnect: vi.fn(async () => undefined),
      request: vi.fn((invoke: (client: unknown) => Effect.Effect<unknown>) =>
        Effect.runPromise(
          invoke({ [WS_METHODS.sourceControlMergeChangeRequest]: mergeWireMethod }),
        ),
      ),
      requestStream: vi.fn(),
      subscribe: vi.fn(() => () => undefined),
    };
    const client = createWsRpcClient(transport as unknown as WsTransport);
    await expect(
      client.sourceControl.mergeChangeRequest({
        cwd: "/repo",
        reference: "42",
        mergeMethod: "squash",
      }),
    ).resolves.toEqual({ outcome: "enqueued" });
    expect(mergeWireMethod).toHaveBeenCalledWith({
      cwd: "/repo",
      reference: "42",
      mergeMethod: "squash",
    });
  });

  it("routes involved change requests to their wire method", async () => {
    const result = { entries: [], sources: [], skippedCwds: [], truncated: false };
    const wire = vi.fn(() => Effect.succeed(result));
    const transport = {
      request: vi.fn((invoke: (client: unknown) => Effect.Effect<unknown>) =>
        Effect.runPromise(invoke({ [WS_METHODS.sourceControlListInvolvedChangeRequests]: wire })),
      ),
    };
    const client = createWsRpcClient(transport as unknown as WsTransport);
    const input = {
      cwds: ["/repo/app"],
      state: "open" as const,
      involvements: ["review-requested" as const],
      sources: "hosts" as const,
    };
    await expect(client.sourceControl.listInvolvedChangeRequests(input)).resolves.toEqual(result);
    expect(wire).toHaveBeenCalledWith(input);
  });

  it("calls the worktree notes wire methods", async () => {
    const snapshot = { projectId: "project", notes: [], limit: 500, truncated: false };
    const listWireMethod = vi.fn(() => Effect.succeed(snapshot));
    const commandWireMethod = vi.fn(() => Effect.succeed(snapshot));
    const transport = {
      request: vi.fn((invoke: (client: unknown) => Effect.Effect<unknown>) =>
        Effect.runPromise(
          invoke({
            [WS_METHODS.notesList]: listWireMethod,
            [WS_METHODS.notesCommand]: commandWireMethod,
          }),
        ),
      ),
    };
    const client = createWsRpcClient(withDomainGroups(transport) as unknown as WsTransport);
    await expect(client.notes.list({ projectId: "project" as never })).resolves.toEqual(snapshot);
    expect(listWireMethod).toHaveBeenCalledWith({ projectId: "project" });
    const command = {
      kind: "delete",
      noteId: "note",
      projectId: "project",
      expectedRevision: 3,
    } as const;
    await expect(client.notes.command(command as never)).resolves.toEqual(snapshot);
    expect(commandWireMethod).toHaveBeenCalledWith(command);
    expect(transport.request).toHaveBeenCalledTimes(2);
  });

  it("passes the daily recap caller's abort signal to the transport", async () => {
    const recapWireMethod = vi.fn(() => Effect.succeed({ date: "2026-10-23" }));
    const transport = {
      request: vi.fn((invoke: (client: unknown) => Effect.Effect<unknown>, _options?: unknown) =>
        Effect.runPromise(invoke({ [WS_METHODS.serverGetDailyRecap]: recapWireMethod })),
      ),
    };
    const client = createWsRpcClient(withDomainGroups(transport) as unknown as WsTransport);
    const input = { date: "2026-10-23", timeZone: "Europe/Berlin" };
    const controller = new AbortController();
    await client.server.getDailyRecap(input, { signal: controller.signal });
    await client.server.getDailyRecap(input);
    expect(recapWireMethod).toHaveBeenCalledWith(input);
    expect(transport.request.mock.calls.map((call) => call[1])).toEqual([
      { signal: controller.signal },
      undefined,
    ]);
  });

  it("reduces vcs status stream events into flat status snapshots", () => {
    const subscribe = vi.fn(<TValue>(_connect: unknown, listener: (value: TValue) => void) => {
      for (const event of [
        {
          _tag: "snapshot",
          local: baseLocalStatus,
          remote: null,
        },
        {
          _tag: "remoteUpdated",
          remote: baseRemoteStatus,
        },
        {
          _tag: "localUpdated",
          local: {
            ...baseLocalStatus,
            hasWorkingTreeChanges: true,
          },
        },
      ] satisfies VcsStatusStreamEvent[]) {
        listener(event as TValue);
      }
      return () => undefined;
    });

    const transport = {
      dispose: vi.fn(async () => undefined),
      isHeartbeatFresh: vi.fn(() => true),
      reconnect: vi.fn(async () => undefined),
      request: vi.fn(),
      requestStream: vi.fn(),
      subscribe,
    } satisfies Pick<
      WsTransport,
      "dispose" | "isHeartbeatFresh" | "reconnect" | "request" | "requestStream" | "subscribe"
    >;

    const client = createWsRpcClient(transport as unknown as WsTransport);
    const listener = vi.fn();

    client.vcs.onStatus({ cwd: "/repo" }, listener);

    expect(listener.mock.calls).toEqual([
      [
        {
          ...baseLocalStatus,
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: 0,
          pr: null,
        },
        { remoteKnown: false },
      ],
      [
        {
          ...baseLocalStatus,
          ...baseRemoteStatus,
        },
        { remoteKnown: true },
      ],
      [
        {
          ...baseLocalStatus,
          ...baseRemoteStatus,
          hasWorkingTreeChanges: true,
        },
        { remoteKnown: true },
      ],
    ]);
    expect(client.isHeartbeatFresh()).toBe(true);
  });
});

it("turns an old node's request decoding defect into an update instruction, without a config round trip", async () => {
  // A v1 node's literal payload schema rejects the v2 request before any handler runs.
  const usage = vi.fn(() => Effect.die('Expected 1, got 2\n  at ["contractVersion"]'));
  const config = vi.fn(() => Effect.succeed({}));
  const transport = {
    request: (invoke: (client: unknown) => Effect.Effect<unknown>) =>
      Effect.runPromise(
        invoke({ [WS_METHODS.serverGetConfig]: config, [WS_METHODS.serverGetUsageSummary]: usage }),
      ),
  };
  const client = createWsRpcClient(withDomainGroups(transport) as unknown as WsTransport);
  await expect(
    client.server.getUsageSummary({ contractVersion: 2, endDate: "2026-08-10", timeZone: "UTC" }),
  ).rejects.toThrow("Update Ryco");
  expect(config).not.toHaveBeenCalled();
  expect(usage).toHaveBeenCalledOnce();
});
it("turns response version decoding failures into an update instruction without a schema dump", async () => {
  const transport = {
    request: (invoke: (client: unknown) => Effect.Effect<unknown>) =>
      Effect.runPromise(
        invoke({
          [WS_METHODS.serverGetConfig]: () => Effect.succeed({ usageContractVersion: 2 }),
          [WS_METHODS.serverGetUsageSummary]: () =>
            // @effect-diagnostics-next-line globalErrorInEffectFailure:off - fakes a decode failure, which reaches the client as a plain Error
            Effect.fail(new Error("Schema decode: contractVersion expected 2, actual 1")),
        }),
      ),
  };
  const client = createWsRpcClient(withDomainGroups(transport) as unknown as WsTransport);
  await expect(
    client.server.getUsageSummary({ contractVersion: 2, endDate: "2026-08-10", timeZone: "UTC" }),
  ).rejects.toThrow("Update Ryco");
});

it("routes content search to its wire method with the caller's abort signal", async () => {
  const searchContent = vi.fn(() => Effect.succeed({ matches: [] }));
  const requestOptions: unknown[] = [];
  const transport = {
    request: (invoke: (client: unknown) => Effect.Effect<unknown>, options?: unknown) => {
      requestOptions.push(options);
      return Effect.runPromise(invoke({ [WS_METHODS.projectsSearchContent]: searchContent }));
    },
  } as unknown as WsTransport;
  const client = createWsRpcClient(transport);
  const input = { cwd: "/repo", query: "needle", limit: 200, cursor: "v1:a.ts" };
  const controller = new AbortController();
  await expect(
    client.projects.searchContent(input, { signal: controller.signal }),
  ).resolves.toEqual({ matches: [] });
  await client.projects.searchContent(input);
  expect(searchContent).toHaveBeenCalledWith(input);
  expect(requestOptions).toEqual([{ signal: controller.signal }, undefined]);
});

it("routes import source selection and reconciliation through the shared transport", async () => {
  const sources = vi.fn(() => Effect.succeed([]));
  const reconcile = vi.fn(() => Effect.succeed({ state: "unknown" }));
  const adopt = vi.fn(() => Effect.succeed({ threadId: "saved-copy", alreadyImported: false }));
  const wire = {
    [WS_METHODS.sessionImportSources]: sources,
    [WS_METHODS.sessionImportReconcile]: reconcile,
    [WS_METHODS.sessionImportAdopt]: adopt,
  };
  const transport = {
    request: (invoke: (client: unknown) => Effect.Effect<unknown>) =>
      Effect.runPromise(invoke(wire)),
  } as unknown as WsTransport;
  const client = createWsRpcClient(transport);
  const input = { source: "codex" as const, key: "a".repeat(64) };
  await client.sessionImport.sources({ source: input.source });
  await client.sessionImport.reconcile({ ...input, cursor: "server-cursor" });
  await client.sessionImport.adopt({ ...input, adoptionToken: "server-proof" });
  expect(sources).toHaveBeenCalledWith({ source: "codex" });
  expect(reconcile).toHaveBeenCalledWith({ ...input, cursor: "server-cursor" });
  expect(adopt).toHaveBeenCalledWith({ ...input, adoptionToken: "server-proof" });
});

it("routes thread forks to the threads.fork wire method", async () => {
  const fork = vi.fn(() =>
    Effect.succeed({
      threadId: "fork-thread",
      projectId: "project",
      replayed: false,
      providerContext: "native",
      checkout: { kind: "current-checkout", worktreePath: null, branch: "main" },
      notices: [],
    }),
  );
  const transport = {
    request: (invoke: (client: unknown) => Effect.Effect<unknown>) =>
      Effect.runPromise(invoke({ [WS_METHODS.threadsFork]: fork })),
  } as unknown as WsTransport;
  const client = createWsRpcClient(transport);
  const input = {
    forkKey: "fork-0123456789abcdef",
    sourceThreadId: "source",
    sourceMessageId: "reply",
    destination: { kind: "current-checkout" as const },
  } as Parameters<typeof client.threads.fork>[0];
  await expect(client.threads.fork(input)).resolves.toMatchObject({ threadId: "fork-thread" });
  expect(fork).toHaveBeenCalledWith(input);
});

it("routes cross-node project copy calls to their wire methods", async () => {
  const pathHints = vi.fn(() => Effect.succeed({ homeDirectory: "/home/user" }));
  const searchDirectories = vi.fn(() => Effect.succeed({ matches: [] }));
  const transferAppend = vi.fn(() => Effect.succeed({ transferId: "t", receivedBytes: 4 }));
  const publishNodeDirectory = vi.fn(() => Effect.succeed({ accepted: 0 }));
  const appRequest = vi.fn();
  // The copy RPCs, with the Agent Control calls only copy uses, ride the same
  // socket through a client of their own group.
  const copyView = {
    request: (invoke: (client: unknown) => Effect.Effect<unknown>) =>
      Effect.runPromise(
        invoke({
          [PROJECT_COPY_WS_METHODS.pathHints]: pathHints,
          [PROJECT_COPY_WS_METHODS.searchDirectories]: searchDirectories,
          [PROJECT_COPY_WS_METHODS.transferAppend]: transferAppend,
          [AGENT_CONTROL_WS_METHODS.publishNodeDirectory]: publishNodeDirectory,
        }),
      ),
    subscribe: vi.fn(() => () => undefined),
  };
  const withClient = vi.fn(() => copyView);
  const transport = { request: appRequest, subscribe: vi.fn(), withClient };
  const client = createWsRpcClient(transport as unknown as WsTransport);
  expect(withClient).not.toHaveBeenCalled();
  await client.projects.pathHints({});
  await client.filesystem.searchDirectories({ query: "app" });
  const append = { transferId: "t", offset: 0, dataBase64: "AAAA" } as Parameters<
    typeof client.projects.transferAppend
  >[0];
  await expect(client.projects.transferAppend(append)).resolves.toEqual({
    transferId: "t",
    receivedBytes: 4,
  });
  await client.agentControl.publishNodeDirectory({ nodes: [] });
  expect(pathHints).toHaveBeenCalledWith({});
  expect(searchDirectories).toHaveBeenCalledWith({ query: "app" });
  expect(transferAppend).toHaveBeenCalledWith(append);
  expect(publishNodeDirectory).toHaveBeenCalledWith({ nodes: [] });

  const listener = vi.fn();
  const importId = "00000000-0000-4000-8000-000000000000" as Parameters<
    typeof client.projects.subscribeImport
  >[0]["importId"];
  client.projects.subscribeImport({ importId }, listener);
  await vi.waitFor(() =>
    expect(copyView.subscribe).toHaveBeenCalledWith(expect.any(Function), listener, {
      tag: PROJECT_COPY_WS_METHODS.subscribeImport,
    }),
  );
  // One copy client per connection, built on the first copy call.
  expect(withClient).toHaveBeenCalledTimes(1);
  expect(appRequest).not.toHaveBeenCalled();
  expect(transport.subscribe).not.toHaveBeenCalled();
});

it("loads the copy RPC client only when a copy call is made, and stops a subscription that ended first", async () => {
  const withClient = vi.fn(() => ({ request: vi.fn(), subscribe: vi.fn(() => () => undefined) }));
  const transport = { request: vi.fn(), subscribe: vi.fn(), withClient };
  const client = createWsRpcClient(transport as unknown as WsTransport);
  const importId = "00000000-0000-4000-8000-000000000000" as Parameters<
    typeof client.projects.subscribeImport
  >[0]["importId"];
  const unsubscribe = client.projects.subscribeImport({ importId }, vi.fn());
  unsubscribe();
  await vi.waitFor(() => expect(withClient).toHaveBeenCalledTimes(1));
  const view = withClient.mock.results[0]!.value;
  await Promise.resolve();
  expect(view.subscribe).not.toHaveBeenCalled();
});

it("sends Agent Control calls through their own group's client, with the tolerant plan view", async () => {
  const listProposals = vi.fn(() => Effect.succeed({ revision: 0, active: [], recent: [] }));
  const getProposal = vi.fn(() => Effect.succeed({ proposal: null }));
  const subscribeProposals = vi.fn(() => Effect.void);
  const methods = {
    [AGENT_CONTROL_WS_METHODS.listProposals]: listProposals,
    [AGENT_CONTROL_WS_METHODS.getProposal]: getProposal,
    [AGENT_CONTROL_WS_METHODS.subscribeProposals]: subscribeProposals,
  };
  const groupView = {
    request: (invoke: (client: unknown) => Effect.Effect<unknown>) =>
      Effect.runPromise(invoke(methods)),
    subscribe: vi.fn((_invoke: (client: unknown) => unknown) => () => undefined),
  };
  const withClient = vi.fn(() => groupView);
  const transport = { request: vi.fn(), subscribe: vi.fn(), withClient };
  const client = createWsRpcClient(transport as unknown as WsTransport);
  const proposalId = "proposal-1" as Parameters<
    typeof client.agentControl.getProposal
  >[0]["proposalId"];

  await client.agentControl.listProposals({ recentLimit: 5 });
  await client.agentControl.getProposal({ proposalId });
  client.agentControl.subscribeProposals(() => undefined);
  await vi.waitFor(() => expect(groupView.subscribe).toHaveBeenCalledTimes(1));
  groupView.subscribe.mock.calls[0]?.[0](methods);

  expect(listProposals).toHaveBeenCalledWith({ recentLimit: 5, planView: "tolerant" });
  expect(getProposal).toHaveBeenCalledWith({ proposalId, planView: "tolerant" });
  expect(subscribeProposals).toHaveBeenCalledWith({
    planView: "tolerant",
    returnUpdates: "receipt",
  });
  // None of them goes through the connection's own (core group) client.
  expect(transport.request).not.toHaveBeenCalled();
  expect(transport.subscribe).not.toHaveBeenCalled();
});

describe("git stacked actions", () => {
  const actionInput = {
    actionId: "6f1c0d3e-8a5b-4c2d-9e7f-1a2b3c4d5e6f",
    cwd: "/repo",
    action: "create_pr" as const,
  };
  const base = { actionId: actionInput.actionId, cwd: "/repo", action: "create_pr" as const };
  const result = { action: "create_pr", pr: { status: "created" } };
  const started = { ...base, kind: "action_started", phases: ["pr"] };
  const finished = { ...base, kind: "action_finished", result };
  const linkFailure = new GitManagerError({
    operation: "git.runStackedAction",
    detail: "Failed to load worktree for pull request link update",
  });

  function streamTransport(wire: Record<string, (input: unknown) => unknown>) {
    return {
      request: (invoke: (client: unknown) => Effect.Effect<unknown>) =>
        Effect.runPromise(invoke(wire)),
      requestStream: (
        connect: (client: unknown) => Stream.Stream<unknown, Error>,
        listener: (value: unknown) => void,
      ) =>
        Effect.runPromise(
          Stream.runForEach(connect(wire), (value) => Effect.sync(() => listener(value))),
        ),
    } as unknown as WsTransport;
  }

  it("keeps the reported result when the stream fails after action_finished", async () => {
    const run = vi.fn(() =>
      Stream.concat(Stream.make(started, finished), Stream.fail(linkFailure)),
    );
    const client = createWsRpcClient(streamTransport({ [WS_METHODS.gitRunStackedAction]: run }));
    const progress: unknown[] = [];

    await expect(
      client.git.runStackedAction(actionInput, { onProgress: (event) => progress.push(event) }),
    ).resolves.toEqual(result);
    expect(progress).toEqual([started, finished]);
    expect(run).toHaveBeenCalledWith(actionInput);
  });

  it("keeps the reported result when the progress handler throws on it", async () => {
    const client = createWsRpcClient(
      streamTransport({ [WS_METHODS.gitRunStackedAction]: () => Stream.make(started, finished) }),
    );

    await expect(
      client.git.runStackedAction(actionInput, {
        onProgress: (event) => {
          if (event.kind === "action_finished") throw new Error("notice failed");
        },
      }),
    ).resolves.toEqual(result);
  });

  it("fails with the stream's failure when no result was reported", async () => {
    const client = createWsRpcClient(
      streamTransport({
        [WS_METHODS.gitRunStackedAction]: () =>
          Stream.concat(Stream.make(started), Stream.fail(linkFailure)),
      }),
    );
    await expect(client.git.runStackedAction(actionInput)).rejects.toBe(linkFailure);

    const silent = createWsRpcClient(
      streamTransport({ [WS_METHODS.gitRunStackedAction]: () => Stream.make(started) }),
    );
    await expect(silent.git.runStackedAction(actionInput)).rejects.toThrow(
      "Git action stream completed without a final result.",
    );
  });

  it("follows and stops an action through their own wire methods", async () => {
    const resume = vi.fn(() =>
      Stream.concat(Stream.make(started, finished), Stream.fail(linkFailure)),
    );
    const cancel = vi.fn(() => Effect.succeed({ cancelled: true }));
    const run = vi.fn(() => Stream.empty);
    const client = createWsRpcClient(
      streamTransport({
        [WS_METHODS.gitRunStackedAction]: run,
        [WS_METHODS.gitResumeStackedAction]: resume,
        [WS_METHODS.gitCancelStackedAction]: cancel,
      }),
    );
    const progress: unknown[] = [];

    await expect(
      client.git.resumeStackedAction(actionInput, { onProgress: (event) => progress.push(event) }),
    ).resolves.toEqual(result);
    expect(resume).toHaveBeenCalledWith(actionInput);
    expect(progress).toEqual([started, finished]);
    await expect(
      client.git.cancelStackedAction({ actionId: actionInput.actionId }),
    ).resolves.toEqual({ cancelled: true });
    expect(cancel).toHaveBeenCalledWith({ actionId: actionInput.actionId });
    expect(run).not.toHaveBeenCalled();
  });
});

it("routes provider sign-in through the shared transport, re-subscribing like any stream", async () => {
  const subscribeWire = vi.fn(() => Stream.empty);
  const start = vi.fn(() => Effect.succeed({ phase: "starting" }));
  const respond = vi.fn(() => Effect.void);
  const wire = {
    [WS_METHODS.providerSignInSubscribe]: subscribeWire,
    [WS_METHODS.providerSignInStart]: start,
    [WS_METHODS.providerSignInRespond]: respond,
  };
  const subscribe = vi.fn(
    (_connect: (client: unknown) => unknown, _listener: unknown, _options: unknown) => () =>
      undefined,
  );
  const transport = {
    request: (invoke: (client: unknown) => Effect.Effect<unknown>) =>
      Effect.runPromise(invoke(wire)),
    subscribe,
  } as unknown as WsTransport;
  const client = createWsRpcClient(withDomainGroups(transport));
  const instanceId = "codex" as Parameters<typeof client.providerSignIn.start>[0]["instanceId"];
  const listener = vi.fn();
  const onResubscribe = vi.fn();

  client.providerSignIn.subscribe({ instanceId }, listener, { onResubscribe });
  await client.providerSignIn.start({ instanceId });
  await client.providerSignIn.respond({ instanceId, flowId: "flow-1", action: { type: "cancel" } });

  const [connect, subscribedListener, options] = subscribe.mock.calls[0]!;
  connect(wire);
  expect(subscribeWire).toHaveBeenCalledWith({ instanceId });
  expect(subscribedListener).toBe(listener);
  expect(options).toEqual({ onResubscribe, tag: WS_METHODS.providerSignInSubscribe });
  expect(start).toHaveBeenCalledWith({ instanceId });
  expect(respond).toHaveBeenCalledWith({
    instanceId,
    flowId: "flow-1",
    action: { type: "cancel" },
  });
});

describe("thread subscription resume points", () => {
  const ORCHESTRATION_SUBSCRIBE_THREAD_WINDOW = "orchestration.subscribeThreadWindow";

  /** Runs each subscription's stream on the wire until interrupted, like the transport. */
  function subscribingTransport(wire: Record<string, (input: unknown) => unknown>) {
    return {
      subscribe: (
        connect: (client: unknown) => Stream.Stream<unknown, Error>,
        listener: (value: unknown) => void,
      ) => {
        const controller = new AbortController();
        void Effect.runPromise(
          Stream.runForEach(connect(wire), (value) => Effect.sync(() => listener(value))),
          { signal: controller.signal },
        ).catch(() => undefined);
        return () => controller.abort();
      },
    } as unknown as WsTransport;
  }

  it("sends the request once a promised resume point settles, with the history mode then", async () => {
    const requests: unknown[] = [];
    const client = createWsRpcClient(
      subscribingTransport({
        [ORCHESTRATION_SUBSCRIBE_THREAD_WINDOW]: (input) => {
          requests.push(input);
          return Stream.never;
        },
      }),
    );
    let resolvePoint: (value: number | null) => void = () => undefined;
    let mode: "active" | "passive" = "passive";
    const unsubscribe = client.orchestration.subscribeThreadWindow!(
      { threadId: "thread-1" as never, limits: {} as never },
      () => undefined,
      {
        resumeFromSequence: () =>
          new Promise<number | null>((resolve) => {
            resolvePoint = resolve;
          }),
        historyRecovery: () => mode,
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requests).toEqual([]);
    mode = "active";
    resolvePoint(17);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requests).toEqual([
      { threadId: "thread-1", limits: {}, resumeFromSequence: 17, historyRecovery: "active" },
    ]);
    unsubscribe();
  });

  it("asks for a snapshot when the point settles empty, and aborts a wait it gives up", async () => {
    const requests: unknown[] = [];
    const client = createWsRpcClient(
      subscribingTransport({
        [ORCHESTRATION_SUBSCRIBE_THREAD_WINDOW]: (input) => {
          requests.push(input);
          return Stream.never;
        },
      }),
    );
    const signals: AbortSignal[] = [];
    const subscribe = (point: (signal: AbortSignal) => Promise<number | null>) =>
      client.orchestration.subscribeThreadWindow!(
        { threadId: "thread-1" as never, limits: {} as never },
        () => undefined,
        {
          resumeFromSequence: (signal) => {
            signals.push(signal);
            return point(signal);
          },
        },
      );
    subscribe(async () => null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requests).toEqual([{ threadId: "thread-1", limits: {} }]);

    const unsubscribe = subscribe(() => new Promise<number | null>(() => undefined));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(signals[1]?.aborted).toBe(false);
    unsubscribe();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(signals[1]?.aborted).toBe(true);
    expect(requests).toHaveLength(1);
  });
});
