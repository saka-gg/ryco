import { Effect, Option } from "effect";
import { ProjectChatError, WS_METHODS } from "@ryco/contracts";

import { observeRpcEffect } from "../observability/RpcInstrumentation.ts";
import { deleteChatFolder } from "../project/chatFolders.ts";
import type { ChatPromotionDependencies, ChatPromotionShape } from "../project/chatPromotion.ts";
import { defineWsHandlers, type WsRpcContext } from "./context.ts";

/**
 * Chat-folder RPCs: "Turn into project…" (preview and promotion) and "Also delete files". A node
 * without chat support refuses all of them with `chats-unavailable` and touches nothing.
 */
export const makeChatProjectHandlers = (ctx: WsRpcContext) => {
  const { ownerEffect } = ctx;
  const unavailable = () =>
    new ProjectChatError({
      reason: "chats-unavailable",
      message: "This server cannot manage chat folders yet.",
    });

  const promotionDeps: Option.Option<ChatPromotionDependencies> = (() => {
    const { projectionProjects, projectionThreads, chatFolders, providerService } = ctx;
    const { projectRelocations, storageAdmission } = ctx;
    if (
      Option.isNone(projectionProjects) ||
      Option.isNone(projectionThreads) ||
      Option.isNone(chatFolders) ||
      Option.isNone(providerService) ||
      Option.isNone(projectRelocations) ||
      Option.isNone(storageAdmission)
    ) {
      return Option.none();
    }
    return Option.some({
      projects: projectionProjects.value,
      threads: projectionThreads.value,
      snapshots: ctx.projectionSnapshotQuery,
      relocations: projectRelocations.value,
      chatFolders: chatFolders.value,
      ...Option.match(ctx.removedChatFolders, {
        onNone: () => ({}),
        onSome: ({ restore }) => ({ restoreChatFolder: restore }),
      }),
      policy: ctx.workspaceAccessPolicy,
      config: ctx.config,
      settings: ctx.serverSettings,
      // The node's "normal code directory", as the add-project and copy dialogs see it.
      ...Option.match(ctx.projectCopy.nodePaths, {
        onNone: () => ({}),
        onSome: (nodePaths) => ({ resolveCodeRoots: nodePaths.resolveCodeRoots }),
      }),
      providers: providerService.value,
      terminals: ctx.terminalManager,
      // Server-internal: the client normalizer refuses a chat's kind and root changes.
      dispatch: ctx.dispatchNormalizedCommand,
      initializeGit: (projectId, options) => ctx.initializeGitForProject(projectId, options),
      storageAdmission: storageAdmission.value,
      git: ctx.gitDriver,
    } satisfies ChatPromotionDependencies);
  })();

  // The promotion (its folder copy, manifests and recovery) loads with the first preview or
  // promotion, built once per connection as before; a failed load is retried by the next call.
  let promotion: Promise<ChatPromotionShape> | null = null;
  const loadPromotion = (deps: ChatPromotionDependencies) =>
    Effect.promise(() => {
      promotion ??= import("../project/chatPromotion.ts").then(
        (module) => module.makeChatPromotion(deps),
        (cause: unknown) => {
          promotion = null;
          throw cause;
        },
      );
      return promotion;
    });

  const withPromotion = <A>(
    use: (promotion: ChatPromotionShape) => Effect.Effect<A, ProjectChatError>,
  ): Effect.Effect<A, ProjectChatError> =>
    Option.match(promotionDeps, {
      onNone: () => Effect.fail(unavailable()),
      onSome: (deps) => Effect.flatMap(loadPromotion(deps), use),
    });

  return defineWsHandlers({
    [WS_METHODS.projectsPromoteChatPreview]: (input) =>
      observeRpcEffect(
        WS_METHODS.projectsPromoteChatPreview,
        ownerEffect(
          WS_METHODS.projectsPromoteChatPreview,
          withPromotion((promotion) => promotion.preview(input)),
        ),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.projectsPromoteChat]: (input) =>
      observeRpcEffect(
        WS_METHODS.projectsPromoteChat,
        ownerEffect(
          WS_METHODS.projectsPromoteChat,
          withPromotion((promotion) => promotion.promote(input)),
        ),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.projectsDeleteChatFolder]: (input) =>
      observeRpcEffect(
        WS_METHODS.projectsDeleteChatFolder,
        ownerEffect(
          WS_METHODS.projectsDeleteChatFolder,
          Effect.gen(function* () {
            const { projectionProjects, projectionThreads, chatFolders, providerService } = ctx;
            if (
              Option.isNone(projectionProjects) ||
              Option.isNone(projectionThreads) ||
              Option.isNone(chatFolders) ||
              Option.isNone(providerService)
            ) {
              return yield* unavailable();
            }
            return yield* deleteChatFolder(
              {
                projects: projectionProjects.value,
                threads: projectionThreads.value,
                chatFolders: chatFolders.value,
                workspaces: ctx.projectionSnapshotQuery,
                settleThreadCleanup: ctx.settleThreadDeletionCleanup,
                listSessions: providerService.value.listSessions,
              },
              input.projectId,
            );
          }),
        ),
        { "rpc.aggregate": "workspace" },
      ),
  });
};
