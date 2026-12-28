import path from "node:path";
import type { ThreadId, ThreadTurnStartBootstrap } from "@ryco/contracts";
import { isSameFilesystemPath } from "@ryco/shared/projectPaths";
import { TEMPORARY_THREAD_WORKTREE_BLOCKED } from "@ryco/shared/temporaryThreadTitle";
import { Effect, Option } from "effect";
import type { ProjectionSnapshotQueryShape } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { ServerSettingsShape } from "../../serverSettings.ts";
import type { WorkspaceAccessPolicyShape } from "../../workspace/Services/WorkspaceAccessPolicy.ts";
import {
  resolveProjectPreferences,
  resolveThreadCreationPreferences,
} from "../../project/projectPreferences.ts";

/** Read and authorize once before bootstrap mutation; caller model choices remain explicit. */
export const resolveBootstrapPreferences = (input: {
  readonly threadId: ThreadId;
  readonly bootstrap: ThreadTurnStartBootstrap | undefined;
  readonly settings: Pick<ServerSettingsShape, "getSettings">;
  readonly projects: Pick<
    ProjectionSnapshotQueryShape,
    "getProjectShellById" | "getActiveProjectByWorkspaceRoot" | "getThreadShellById"
  >;
  readonly workspaceAccess: Pick<WorkspaceAccessPolicyShape, "assertExistingPath">;
}) =>
  Effect.gen(function* () {
    const { bootstrap } = input;
    if (bootstrap?.prepareWorktree) {
      // Older clients can also request a checkout for a started thread when its branch
      // no longer matches the project's. Never create it or silently run on a different branch.
      const temporary = bootstrap.createThread
        ? bootstrap.createThread.temporary
        : Option.getOrNull(yield* input.projects.getThreadShellById(input.threadId))?.temporary;
      if (temporary) return yield* Effect.fail(new Error(TEMPORARY_THREAD_WORKTREE_BLOCKED));
    }
    const settings = yield* input.settings.getSettings;
    const projectId = bootstrap?.createThread?.projectId;
    const cwd = bootstrap?.prepareWorktree?.projectCwd;
    const project = projectId
      ? yield* input.projects.getProjectShellById(projectId).pipe(Effect.map(Option.getOrNull))
      : cwd
        ? yield* input.projects
            .getActiveProjectByWorkspaceRoot(cwd)
            .pipe(Effect.map(Option.getOrNull))
        : null;
    if ((bootstrap?.createThread || bootstrap?.prepareWorktree) && !project)
      return yield* Effect.fail(new Error("Project is unavailable for thread creation."));
    if (projectId && project?.id !== projectId)
      return yield* Effect.fail(new Error("Worktree must belong to the selected node project."));
    if (cwd && project) {
      const authorize = (path: string) =>
        input.workspaceAccess.assertExistingPath({
          path,
          operation: "git.bootstrapPrepareWorktree",
        });
      const authorizedRoot = yield* authorize(project.workspaceRoot);
      const authorizedCwd = cwd === project.workspaceRoot ? authorizedRoot : yield* authorize(cwd);
      // One folder on Windows, whatever its letter case or separators (`isSameFilesystemPath`).
      if (!isSameFilesystemPath(path.resolve(authorizedRoot), path.resolve(authorizedCwd)))
        return yield* Effect.fail(
          new Error("Worktree workspace does not match the selected project."),
        );
    }
    const choices = resolveThreadCreationPreferences({
      effective: resolveProjectPreferences({ settings, ...(project ? { project } : {}) }),
      ...(bootstrap?.createThread ? { modelSelection: bootstrap.createThread.modelSelection } : {}),
      ...(bootstrap?.runSetupScript === undefined
        ? {}
        : { runSetupScript: bootstrap.runSetupScript }),
    });
    return {
      settings,
      project,
      choices,
      // Existing checkouts keep their established opt-in setup behavior.
      runSetupScript:
        bootstrap?.runSetupScript ?? (bootstrap?.prepareWorktree ? choices.runSetupScript : false),
    };
  });
