import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema } from "effect";
import {
  AuthRpcError,
  AuthSessionId,
  CommandId,
  EnvironmentId,
  MessageId,
  ORCHESTRATION_WS_METHODS,
  OrchestrationDispatchCommandError,
  OrchestrationGetSnapshotError,
  ProjectId,
  SourceControlProviderError,
  ThreadId,
  ClientOrchestrationCommand,
  LinkedQueueMutation,
  type OrchestrationCommand,
  WS_METHODS,
} from "@ryco/contracts";
import { rpcAccessFor } from "@ryco/shared/rpcAccessPolicy";

import { ServerConfig } from "../config.ts";
import type { AuthenticatedSession } from "../auth/Services/ServerAuth.ts";
import { authorizeWsRpc, type WsRpcAccess } from "../auth/wsAuthorization.ts";
import { WorkspaceAccessPolicyLayer } from "../workspace/Layers/WorkspaceAccessPolicy.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";
import type { SourceControlProviderShape } from "../sourceControl/SourceControlProvider.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import {
  ProjectionWorktreeRepository,
  type ProjectionWorktreeRepositoryShape,
} from "../persistence/Services/ProjectionWorktrees.ts";
import {
  SourceControlProviderRegistry,
  type SourceControlProviderRegistryShape,
} from "../sourceControl/SourceControlProviderRegistry.ts";
import { directRpcPrincipal } from "./RpcPrincipal.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { WsRpcContext } from "./context.ts";
import { makeOrchestrationHandlers } from "./orchestrationRpc.ts";
import { makeProviderHandlers } from "./providerRpc.ts";
import { makeSourceControlHandlers } from "./sourceControlRpc.ts";

const normalizationLayer = Layer.mergeAll(
  ServerConfig.layerTest(process.cwd(), { prefix: "ryco-ws-auth-rpc-test-" }),
  WorkspaceAccessPolicyLayer(undefined),
  WorkspacePathsLive,
).pipe(Layer.provideMerge(NodeServices.layer));

const sourceControlHandlerLayer = Layer.mergeAll(
  Layer.succeed(OrchestrationEngineService, {} as OrchestrationEngineShape),
  Layer.succeed(ProjectionWorktreeRepository, {} as ProjectionWorktreeRepositoryShape),
  Layer.succeed(SourceControlProviderRegistry, {} as SourceControlProviderRegistryShape),
);

const makeSession = (role: AuthenticatedSession["role"]): AuthenticatedSession => ({
  sessionId: AuthSessionId.make(`session-${role}`),
  chainId: AuthSessionId.make(`session-${role}`),
  subject: role,
  method: "browser-session-cookie",
  role,
});

const makeAccessGuards = (role: AuthenticatedSession["role"]) => {
  const session = makeSession(role);

  const withAccess = <A, E, R>(
    access: WsRpcAccess,
    method: string,
    effect: Effect.Effect<A, E, R>,
  ) => authorizeWsRpc(session, access, method).pipe(Effect.flatMap(() => effect));

  const ownerEffect = <A, E, R>(method: string, effect: Effect.Effect<A, E, R>) =>
    withAccess("owner", method, effect);

  return { ownerEffect, withAccess };
};

const dispatchCommand: ClientOrchestrationCommand = {
  type: "thread.manual-position.set",
  commandId: CommandId.make("cmd-dispatch"),
  threadId: ThreadId.make("thread-dispatch"),
  position: 10,
  changedAt: "2026-01-01T00:00:00.000Z",
};

type OrchestrationHandlers = ReturnType<typeof makeOrchestrationHandlers>;

function getTestHandler<Input, Output, Error = unknown>(
  handlers: OrchestrationHandlers,
  method: keyof OrchestrationHandlers,
): (input: Input) => Effect.Effect<Output, Error, never> {
  const handler = handlers[method];
  if (!handler) {
    throw new Error(`Missing RPC handler for ${String(method)}`);
  }
  return handler as unknown as (input: Input) => Effect.Effect<Output, Error, never>;
}

const makeOrchestrationContext = (role: AuthenticatedSession["role"]) => {
  const dispatched: OrchestrationCommand[] = [];
  const recorded: OrchestrationCommand[] = [];
  const ctx = {
    ...makeAccessGuards(role),
    principal: directRpcPrincipal(makeSession(role)),
    serverCommandId: (tag: string) => CommandId.make(`server:${tag}`),
    // The server's own commands, past the client's normalized ones.
    orchestrationEngine: {
      dispatch: (command: OrchestrationCommand) =>
        Effect.sync(() => {
          recorded.push(command);
          return { sequence: 8 };
        }),
    },
    dispatchNormalizedCommand: (command: OrchestrationCommand) =>
      Effect.sync(() => {
        dispatched.push(command);
        return { sequence: 7 };
      }),
    projectionSnapshotQuery: {
      getThreadShellById: () => Effect.succeed(Option.none()),
      searchThreadMessages: () => Effect.succeed([]),
    },
    terminalManager: {
      close: () => Effect.void,
    },
  } as unknown as WsRpcContext;

  return { ctx, dispatched, recorded };
};

it.effect("uses the viewer guard for the machine sample requested during shell startup", () =>
  Effect.gen(function* () {
    const { ctx } = makeOrchestrationContext("client");
    const sample = { cpuCount: 4, totalMemoryBytes: 1024, availableMemoryBytes: 512 };
    const guarded: Array<{ readonly access: WsRpcAccess; readonly method: string }> = [];
    const handlers = makeProviderHandlers({
      ...ctx,
      config: { ...ctx.config, stateDir: tmpdir() },
      hostResources: { sample: Effect.succeed(sample) },
      withAccess: (access, method, effect) => {
        guarded.push({ access, method });
        return ctx.withAccess(access, method, effect);
      },
    });
    const method = WS_METHODS.serverGetHostResources;
    expect(rpcAccessFor(method)).toBe("viewer");
    expect(yield* handlers[method]({})).toEqual(sample);
    expect(guarded).toEqual([{ method, access: "viewer" }]);
  }),
);

it.effect("allows owner sessions to dispatch orchestration commands", () =>
  Effect.gen(function* () {
    const { ctx, dispatched } = makeOrchestrationContext("owner");
    const handlers = makeOrchestrationHandlers(ctx);
    const dispatchHandler = getTestHandler<
      ClientOrchestrationCommand,
      { readonly sequence: number },
      AuthRpcError | OrchestrationDispatchCommandError
    >(handlers, ORCHESTRATION_WS_METHODS.dispatchCommand);
    const result = yield* dispatchHandler(dispatchCommand).pipe(Effect.provide(normalizationLayer));

    expect(result).toEqual({ sequence: 7 });
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.type).toBe("thread.manual-position.set");
  }),
);

it.effect("binds queue additions and changes to the authenticated link and the sending chat", () =>
  Effect.gen(function* () {
    const { ctx, dispatched, recorded } = makeOrchestrationContext("owner");
    const link = {
      linkId: "link-0123456789abcdef",
      peerLabel: "Sender",
      peerEnvironmentId: EnvironmentId.make("environment-sender"),
    };
    const handlers = makeOrchestrationHandlers({
      ...ctx,
      principal: { ...ctx.principal, nodeLink: link },
      turnOrigin: { connection: "remote", linkedNodeLabel: link.peerLabel },
    });
    const callerThreadId = ThreadId.make("sender");
    const threadId = ThreadId.make("target");
    const createdAt = "2026-01-01T00:00:00.000Z";
    const command = Schema.decodeUnknownSync(ClientOrchestrationCommand)({
      type: "thread.queue.add",
      threadId,
      createdAt,
      commandId: "add-linked",
      linkedAgentThreadId: callerThreadId,
      entry: {
        text: "Hello",
        messageId: "queued",
        modelSelection: { instanceId: "codex", model: "gpt-5" },
        runtimeMode: "approval-required",
        interactionMode: "default",
        attachments: [],
      },
    });
    type DispatchError = AuthRpcError | OrchestrationDispatchCommandError;
    type DispatchResult = { readonly sequence: number };
    const add = getTestHandler<ClientOrchestrationCommand, DispatchResult, DispatchError>(
      handlers,
      ORCHESTRATION_WS_METHODS.dispatchCommand,
    );
    yield* add(command).pipe(
      Effect.provideService(ProjectionSnapshotQuery, ctx.projectionSnapshotQuery),
      Effect.provide(normalizationLayer),
    );
    expect(dispatched[0]).toMatchObject({
      author: "agent",
      queuedBy: callerThreadId,
      queuedByLinkId: link.linkId,
      origin: { linkedNodeLabel: "Sender" },
    });
    // The target notes who wrote to it, by the link's own record of that node.
    expect(recorded).toEqual([
      expect.objectContaining({
        type: "thread.work-group.record",
        threadId,
        peer: { environmentId: link.peerEnvironmentId, threadId: callerThreadId },
      }),
    ]);
    const change = Schema.decodeUnknownSync(LinkedQueueMutation)({
      callerThreadId,
      command: {
        type: "thread.queue.remove",
        threadId,
        createdAt,
        commandId: "remove-linked",
        messageIds: ["queued"],
      },
    });
    const remove = getTestHandler<typeof change, DispatchResult, DispatchError>(
      handlers,
      WS_METHODS.linkedQueueMutation,
    );
    yield* remove(change).pipe(Effect.provide(normalizationLayer));
    expect(dispatched[1]).toMatchObject({ queuedBy: callerThreadId, queuedByLinkId: link.linkId });
    const local = getTestHandler<typeof change, DispatchResult, DispatchError>(
      makeOrchestrationHandlers(ctx),
      WS_METHODS.linkedQueueMutation,
    );
    expect(yield* Effect.flip(local(change))).toBeInstanceOf(OrchestrationDispatchCommandError);
    expect(dispatched).toHaveLength(2);
  }),
);

it.effect("names the starting chat of a thread only when a node link starts it", () =>
  Effect.gen(function* () {
    const { ctx, dispatched } = makeOrchestrationContext("owner");
    const link = {
      linkId: "link-0123456789abcdef",
      peerLabel: "Sender",
      peerEnvironmentId: EnvironmentId.make("environment-sender"),
    };
    const createdAt = "2026-01-01T00:00:00.000Z";
    const start = (commandId: string) =>
      Schema.decodeUnknownSync(ClientOrchestrationCommand)({
        type: "thread.turn.start",
        commandId,
        threadId: "child",
        linkedAgentThreadId: "sender",
        // Never read from a client: only the link says who is on the other side.
        startedBy: { environmentId: "forged", threadId: "forged", nodeLabel: "Forged" },
        message: { messageId: "first", role: "user", text: "Go", attachments: [] },
        runtimeMode: "approval-required",
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: "project",
            title: "Child",
            modelSelection: { instanceId: "codex", model: "gpt-5" },
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
      });
    const dispatchOver = (context: WsRpcContext, commandId: string) =>
      getTestHandler<
        ClientOrchestrationCommand,
        { readonly sequence: number },
        AuthRpcError | OrchestrationDispatchCommandError
      >(
        makeOrchestrationHandlers(context),
        ORCHESTRATION_WS_METHODS.dispatchCommand,
      )(start(commandId)).pipe(
        Effect.provideService(ProjectionSnapshotQuery, ctx.projectionSnapshotQuery),
        Effect.provide(normalizationLayer),
      );
    yield* dispatchOver({ ...ctx, principal: { ...ctx.principal, nodeLink: link } }, "linked");
    yield* dispatchOver(ctx, "plain");
    expect(dispatched[0]).toMatchObject({
      startedBy: {
        environmentId: link.peerEnvironmentId,
        threadId: "sender",
        nodeLabel: "Sender",
      },
    });
    expect(dispatched[1]).not.toHaveProperty("startedBy");
  }),
);

it.effect("routes orchestration message search through the projection query", () =>
  Effect.gen(function* () {
    const { ctx } = makeOrchestrationContext("owner");
    let received: {
      query: string;
      projectId?: ProjectId | undefined;
      limit: number;
    } | null = null;
    const searchResult = {
      threadId: ThreadId.make("thread-search"),
      messageId: MessageId.make("message-search"),
      snippet: "authentication result",
      timestamp: "2026-03-01T00:00:00.000Z",
    };
    const handlers = makeOrchestrationHandlers({
      ...ctx,
      projectionSnapshotQuery: {
        ...ctx.projectionSnapshotQuery,
        searchThreadMessages: (input) =>
          Effect.sync(() => {
            received = input;
            return [searchResult];
          }),
      },
    } as WsRpcContext);
    const searchHandler = getTestHandler<
      {
        readonly query: string;
        readonly projectId?: ProjectId | undefined;
        readonly limit: number;
      },
      readonly (typeof searchResult)[],
      OrchestrationGetSnapshotError
    >(handlers, ORCHESTRATION_WS_METHODS.searchThreadMessages);

    const result = yield* searchHandler({
      query: "authentication",
      projectId: ProjectId.make("project-search"),
      limit: 500,
    });

    expect(received).toEqual({
      query: "authentication",
      projectId: ProjectId.make("project-search"),
      limit: 50,
    });
    expect(result).toEqual([searchResult]);
  }),
);

it.effect("guards both message-search methods with the same viewer tier", () =>
  Effect.gen(function* () {
    const { ctx } = makeOrchestrationContext("client");
    const guarded: Array<{ readonly access: WsRpcAccess; readonly method: string }> = [];
    const searchResult = {
      threadId: ThreadId.make("thread-search"),
      messageId: MessageId.make("message-search"),
      snippet: "needle",
      timestamp: "2026-03-01T00:00:00.000Z",
    };
    const handlers = makeOrchestrationHandlers({
      ...ctx,
      withAccess: <A, E, R>(access: WsRpcAccess, method: string, effect: Effect.Effect<A, E, R>) =>
        Effect.suspend(() => {
          guarded.push({ access, method });
          return ctx.withAccess(access, method, effect);
        }),
      projectionSnapshotQuery: {
        ...ctx.projectionSnapshotQuery,
        searchThreadMessages: () => Effect.succeed([searchResult]),
      },
    } as WsRpcContext);
    const orchestrationSearch = getTestHandler<
      { readonly query: string; readonly limit: number },
      readonly (typeof searchResult)[],
      OrchestrationGetSnapshotError | AuthRpcError
    >(handlers, ORCHESTRATION_WS_METHODS.searchThreadMessages);
    const threadsSearch = getTestHandler<
      { readonly query: string },
      { readonly results: readonly (typeof searchResult)[] },
      AuthRpcError
    >(handlers, WS_METHODS.searchThreadMessages);

    expect(yield* orchestrationSearch({ query: "needle", limit: 5 })).toEqual([searchResult]);
    expect(yield* threadsSearch({ query: "needle" })).toEqual({ results: [searchResult] });
    expect(guarded).toEqual([
      { access: "viewer", method: ORCHESTRATION_WS_METHODS.searchThreadMessages },
      { access: "viewer", method: WS_METHODS.searchThreadMessages },
    ]);
  }),
);

it.effect(
  "lets client sessions read a thread's attachments, but only attachments of its messages",
  () =>
    Effect.gen(function* () {
      const attachmentsDir = mkdtempSync(join(tmpdir(), "ryco-read-chunk-"));
      const attachmentId = "thread-read-11111111-2222-4333-8444-555555555555-html";
      writeFileSync(join(attachmentsDir, attachmentId), "<p>chart</p>");
      const message = {
        id: MessageId.make("message-page"),
        role: "assistant",
        text: " ",
        attachments: [
          {
            type: "file",
            id: attachmentId,
            name: "Chart.html",
            mimeType: "text/html",
            sizeBytes: 12,
          },
        ],
      };
      const { ctx } = makeOrchestrationContext("client");
      const handlers = makeOrchestrationHandlers({
        ...ctx,
        config: { attachmentsDir },
        projectionSnapshotQuery: {
          ...ctx.projectionSnapshotQuery,
          getThreadMessageById: (input: { readonly messageId: MessageId }) =>
            Effect.succeed(input.messageId === message.id ? Option.some(message) : Option.none()),
        },
      } as unknown as WsRpcContext);
      const readChunk = getTestHandler<
        {
          readonly threadId: ThreadId;
          readonly messageId: MessageId;
          readonly attachmentId: string;
          readonly offset: number;
        },
        { readonly dataBase64: string; readonly totalBytes: number },
        { readonly _tag: string }
      >(handlers, WS_METHODS.chatAttachmentsReadChunk);
      const reference = { threadId: ThreadId.make("thread-read"), attachmentId, offset: 0 };

      const chunk = yield* readChunk({ ...reference, messageId: message.id });
      expect(Buffer.from(chunk.dataBase64, "base64").toString("utf8")).toBe("<p>chart</p>");
      const unrelated = yield* Effect.flip(
        readChunk({ ...reference, messageId: MessageId.make("other-message") }),
      );
      expect(unrelated._tag).toBe("ChatAttachmentReadError");
    }),
);

it.effect("rejects client sessions from orchestration dispatch", () =>
  Effect.gen(function* () {
    const { ctx, dispatched } = makeOrchestrationContext("client");
    const handlers = makeOrchestrationHandlers(ctx);
    const dispatchHandler = getTestHandler<
      ClientOrchestrationCommand,
      { readonly sequence: number },
      AuthRpcError
    >(handlers, ORCHESTRATION_WS_METHODS.dispatchCommand);
    const error = yield* Effect.flip(
      dispatchHandler(dispatchCommand).pipe(Effect.provide(normalizationLayer)),
    );

    if (error._tag !== "AuthRpcError") {
      throw new Error(`Expected AuthRpcError, received ${error._tag}`);
    }
    expect(error.status).toBe(403);
    expect(error.message).toBe("Only owner sessions can call orchestration.dispatchCommand.");
    expect(dispatched).toHaveLength(0);
  }),
);

const makeSourceControlContext = (role: AuthenticatedSession["role"]) => {
  let resolveCalls = 0;
  let refreshCalls = 0;
  let listCalls = 0;
  const provider = {
    kind: "github",
    listChangeRequests: (input) =>
      Effect.sync(() => {
        listCalls += 1;
        expect(input).toEqual({
          cwd: "/tmp/project",
          headSelector: "",
          state: "open",
          limit: 5,
        });
        return [];
      }),
    searchChangeRequests: () => Effect.die("searchChangeRequests should not be called"),
  } satisfies Pick<
    SourceControlProviderShape,
    "kind" | "listChangeRequests" | "searchChangeRequests"
  >;

  const ctx = {
    ...makeAccessGuards(role),
    sourceControlRegistry: {
      resolve: () =>
        Effect.sync(() => {
          resolveCalls += 1;
          return provider as unknown as SourceControlProviderShape;
        }),
    },
    refreshLinkedWorktreeSourceControlStates: () =>
      Effect.sync(() => {
        refreshCalls += 1;
      }),
    gitWorkflow: {
      cachedRepositoryList: <A, E, R>(input: { readonly load: Effect.Effect<A, E, R> }) =>
        input.load,
    },
  } as unknown as WsRpcContext;

  return {
    ctx,
    getState: () => ({ listCalls, refreshCalls, resolveCalls }),
  };
};

it.effect("allows owner sessions to list source-control change requests", () =>
  Effect.gen(function* () {
    const { ctx, getState } = makeSourceControlContext("owner");
    const handlers = makeSourceControlHandlers(ctx);
    const result = yield* handlers[WS_METHODS.sourceControlListChangeRequests]({
      cwd: "/tmp/project",
      state: "open",
      limit: 5,
    }).pipe(Effect.provide(sourceControlHandlerLayer));

    expect(result).toEqual([]);
    expect(getState()).toEqual({ listCalls: 1, refreshCalls: 1, resolveCalls: 1 });
  }),
);

it.effect("rejects client sessions from source-control change-request listing", () =>
  Effect.gen(function* () {
    const { ctx, getState } = makeSourceControlContext("client");
    const handlers = makeSourceControlHandlers(ctx);
    const error = yield* Effect.flip(
      handlers[WS_METHODS.sourceControlListChangeRequests]({
        cwd: "/tmp/project",
        state: "open",
        limit: 5,
      }).pipe(Effect.provide(sourceControlHandlerLayer)),
    );

    if (error._tag !== "AuthRpcError") {
      throw new Error(`Expected AuthRpcError, received ${error._tag}`);
    }
    expect(error.status).toBe(403);
    expect(error.message).toBe("Only owner sessions can call sourceControl.listChangeRequests.");
    expect(getState()).toEqual({ listCalls: 0, refreshCalls: 0, resolveCalls: 0 });
  }),
);

it.effect("returns a provider error when pull request merge is unsupported", () =>
  Effect.gen(function* () {
    // A host the capability matrix gives no merge support.
    const provider = { kind: "unknown" } as SourceControlProviderShape;
    const ctx = {
      ...makeAccessGuards("owner"),
      sourceControlRegistry: { resolve: () => Effect.succeed(provider) },
      refreshStateForLinkedReference: () => Effect.void,
      refreshLinkedWorktreeSourceControlStates: () => Effect.void,
      refreshGitStatus: () => Effect.void,
    } as unknown as WsRpcContext;
    const handlers = makeSourceControlHandlers(ctx);
    const error = yield* handlers[WS_METHODS.sourceControlMergeChangeRequest]({
      cwd: "/tmp/project",
      reference: "42",
      mergeMethod: "merge",
    }).pipe(Effect.flip, Effect.provide(sourceControlHandlerLayer));

    expect(Schema.is(SourceControlProviderError)(error)).toBe(true);
    if (Schema.is(SourceControlProviderError)(error)) {
      expect(error.provider).toBe("unknown");
      expect(error.detail).toBe(
        "This source control provider does not support merging change requests.",
      );
    }
  }),
);

it.effect(
  "viewed files and unpublished drafts honor the source-control authorization boundary",
  () =>
    Effect.gen(function* () {
      let resolveCalls = 0;
      const ctx = {
        ...makeAccessGuards("client"),
        sourceControlRegistry: {
          resolve: () =>
            Effect.suspend(() => {
              resolveCalls += 1;
              return Effect.die("must not resolve");
            }),
        },
      } as unknown as WsRpcContext;
      const handlers = makeSourceControlHandlers(ctx);
      const input = { cwd: "/tmp/project", reference: "42" };
      const readError = yield* handlers[WS_METHODS.sourceControlGetChangeRequestFilesViewed](
        input,
      ).pipe(Effect.flip, Effect.provide(sourceControlHandlerLayer));
      const writeError = yield* handlers[WS_METHODS.sourceControlSetChangeRequestFileViewed]({
        ...input,
        path: "a",
        viewed: true,
        expectedHeadSha: "head",
      }).pipe(Effect.flip, Effect.provide(sourceControlHandlerLayer));
      expect(readError._tag).toBe("AuthRpcError");
      expect(writeError._tag).toBe("AuthRpcError");
      const method = WS_METHODS.sourceControlTransferReviewDraft;
      expect(rpcAccessFor(method)).toBe("owner");
      const draftError = yield* handlers[method]({
        target: {
          projectId: ProjectId.make("project"),
          cwd: input.cwd,
          provider: "github",
          number: 42,
          url: "https://example.invalid/team/app/pull/42",
          headSha: "abc1234",
          baseRefName: "main",
          baseSha: null,
          viewer: "reviewer",
        },
        action: { kind: "inspect" },
      }).pipe(Effect.flip, Effect.provide(sourceControlHandlerLayer));
      expect(draftError._tag).toBe("AuthRpcError");
      expect(resolveCalls).toBe(0);
    }),
);

it.effect("unsupported providers advertise viewed capability and reject writes", () =>
  Effect.gen(function* () {
    const provider = { kind: "gitlab" } as SourceControlProviderShape;
    const ctx = {
      ...makeAccessGuards("owner"),
      sourceControlRegistry: { resolve: () => Effect.succeed(provider) },
    } as unknown as WsRpcContext;
    const handlers = makeSourceControlHandlers(ctx);
    const input = { cwd: "/tmp/project", reference: "42" };
    const result = yield* handlers[WS_METHODS.sourceControlGetChangeRequestFilesViewed](input).pipe(
      Effect.provide(sourceControlHandlerLayer),
    );
    expect(result).toEqual({
      provider: "gitlab",
      capability: { storage: "unsupported" },
      headSha: null,
      files: [],
    });
    const error = yield* handlers[WS_METHODS.sourceControlSetChangeRequestFileViewed]({
      ...input,
      path: "a",
      viewed: true,
      expectedHeadSha: "head",
    }).pipe(Effect.flip, Effect.provide(sourceControlHandlerLayer));
    expect(error._tag).toBe("SourceControlProviderError");
  }),
);
