import { ProjectId } from "@ryco/contracts";
import {
  projectScriptRuntimeEnv,
  projectSetupTerminalId,
  setupProjectScript,
} from "@ryco/shared/projectScripts";
import { Cause, Deferred, Effect, Layer, Option } from "effect";

import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { TerminalManager } from "../../terminal/Services/Manager.ts";
import { pendingWorktreeDependencyReuse } from "../../vcs/worktreeDependencyReuseRegistry.ts";
import {
  type ProjectSetupScriptRunnerShape,
  ProjectSetupScriptRunner,
} from "../Services/ProjectSetupScriptRunner.ts";

const makeProjectSetupScriptRunner = Effect.gen(function* () {
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const terminalManager = yield* TerminalManager;

  const runForThread: ProjectSetupScriptRunnerShape["runForThread"] = (input) =>
    Effect.gen(function* () {
      const project =
        (input.projectId
          ? yield* projectionSnapshotQuery
              .getProjectShellById(ProjectId.make(input.projectId))
              .pipe(Effect.map(Option.getOrUndefined))
          : null) ??
        (input.projectCwd
          ? yield* projectionSnapshotQuery
              .getActiveProjectByWorkspaceRoot(input.projectCwd)
              .pipe(Effect.map(Option.getOrUndefined))
          : null) ??
        null;

      if (!project) {
        return yield* Effect.fail(new Error("Project was not found for setup script execution."));
      }

      const script = setupProjectScript(project.scripts);
      if (!script) {
        return {
          status: "no-script",
        } as const;
      }

      const terminalId = input.preferredTerminalId ?? projectSetupTerminalId(script.id);
      const cwd = input.worktreePath;
      const env = projectScriptRuntimeEnv({
        project: { cwd: project.workspaceRoot },
        worktreePath: input.worktreePath,
      });

      yield* terminalManager.open({
        threadId: input.threadId,
        terminalId,
        cwd,
        worktreePath: input.worktreePath,
        env,
      });
      // The setup terminal's id is fixed per thread and script, so the open above may have
      // reattached a shell that is still running an earlier setup or something typed into it.
      const writeCommand = Effect.suspend(() =>
        terminalManager.write({
          threadId: input.threadId,
          terminalId,
          data: `${script.command}\r`,
          requireIdle: true,
        }),
      );
      const started = {
        status: "started",
        scriptId: script.id,
        scriptName: script.name,
        terminalId,
        cwd,
      } as const;

      // A dependency reuse still cloning into this worktree: the install waits for it and then
      // finds the trees in place. The caller does not wait (the reuse is bounded, but a first
      // turn need not start later for it); a command that cannot be typed then is logged.
      const pendingReuse = yield* pendingWorktreeDependencyReuse(input.worktreePath);
      if (Option.isNone(pendingReuse)) {
        yield* writeCommand;
        return started;
      }
      const written = yield* Deferred.make<void>();
      yield* pendingReuse.value.pipe(
        Effect.andThen(writeCommand),
        Effect.catchCause((cause) =>
          Effect.logWarning("worktree setup script could not be typed after dependency reuse", {
            threadId: input.threadId,
            terminalId,
            cause: Cause.pretty(cause),
          }),
        ),
        Effect.ensuring(Deferred.succeed(written, undefined)),
        Effect.forkDetach,
      );
      return { ...started, commandWritten: Deferred.await(written) };
    });

  return {
    runForThread,
  } satisfies ProjectSetupScriptRunnerShape;
});

export const ProjectSetupScriptRunnerLive = Layer.effect(
  ProjectSetupScriptRunner,
  makeProjectSetupScriptRunner,
);
