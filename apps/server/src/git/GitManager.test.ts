import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  PlatformError,
  Result,
  Scope,
} from "effect";
import { ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";
import { describe, expect } from "vite-plus/test";
import type {
  GitActionProgressEvent,
  GitPreparePullRequestThreadInput,
  ModelSelection,
  ThreadId,
  OrchestrationProjectShell,
  ServerSettingsPatch,
} from "@ryco/contracts";

import {
  DEFAULT_SERVER_SETTINGS,
  GitCommandError,
  GitStagedIndexChangedError,
  ProjectId,
  ProviderInstanceId,
  TextGenerationError,
} from "@ryco/contracts";
import { applyServerSettingsPatch } from "@ryco/shared/serverSettings";
import { type GitManagerShape } from "./GitManager.ts";
import {
  GitHubCliError,
  GITHUB_PULL_REQUEST_LIST_JSON_FIELDS,
  GITHUB_PULL_REQUEST_SUMMARY_JSON_FIELDS,
  GITHUB_PULL_REQUEST_SUMMARY_LIST_JSON_FIELDS,
  type GitHubCliShape,
  type GitHubPullRequestSummary,
  GitHubCli,
  formatGitHubJsonFields,
} from "../sourceControl/GitHubCli.ts";
import { decodeGitHubPullRequestListJson } from "../sourceControl/gitHubPullRequests.ts";
import {
  makeTextGenerationFromRegistry,
  type TextGenerationShape,
  TextGeneration,
} from "../textGeneration/TextGeneration.ts";
import type { ProviderInstanceRegistryShape } from "../provider/Services/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { makeGitVcsDriverCore } from "../vcs/GitVcsDriverCore.ts";
import { readGitLocalChanges } from "../vcs/GitIndexReview.ts";
import { WorkspaceAccessPolicyLayer } from "../workspace/Layers/WorkspaceAccessPolicy.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitHubSourceControlProvider from "../sourceControl/GitHubSourceControlProvider.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import { githubDiscovery } from "../sourceControl/SourceControlProviderDiscoveryCatalog.ts";
import {
  ForgeRateLimitStore,
  ForgeRateLimits,
  withForgeRateLimitGuards,
} from "../sourceControl/forgeRateLimit.ts";
import { pausedUntilOf } from "../sourceControl/lastGoodWhilePaused.ts";
import { inBackgroundProcessLane } from "../processGovernor.ts";
import { makeRestartSensitiveWork, RestartSensitiveWork } from "../updates/restartSensitiveWork.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import { makeGitManager, type MakeGitManagerOptions } from "./GitManager.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { TextGenerationPolicy } from "../textGeneration/TextGenerationPolicy.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { configureTestGitCommitIdentity } from "../vcs/testing/GitTestRepo.ts";
import {
  ProjectSetupScriptRunner,
  type ProjectSetupScriptRunnerInput,
  type ProjectSetupScriptRunnerShape,
} from "../project/Services/ProjectSetupScriptRunner.ts";

interface FakeGhScenario {
  prListSequence?: string[];
  prListByHeadSelector?: Record<string, string>;
  prListSequenceByHeadSelector?: Record<string, string[]>;
  createdPrUrl?: string;
  defaultBranch?: string;
  pullRequest?: {
    number: number;
    title: string;
    url: string;
    baseRefName: string;
    headRefName: string;
    state?: "open" | "closed" | "merged";
    isCrossRepository?: boolean;
    headRepositoryNameWithOwner?: string | null;
    headRepositoryOwnerLogin?: string | null;
  };
  repositoryCloneUrls?: Record<string, { url: string; sshUrl: string }>;
  failWith?: GitHubCliError;
  /** Fails only repository-wide `pr list` calls (no `--head`); read per call when a function. */
  failRepositoryListWith?: GitHubCliError | (() => GitHubCliError | undefined);
}

function fakeGhOutput(stdout: string): VcsProcess.VcsProcessOutput {
  return {
    exitCode: ChildProcessSpawner.ExitCode(0),
    stdout,
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

interface FakeGitTextGeneration {
  generateCommitMessage: (input: {
    cwd: string;
    branch: string | null;
    stagedSummary: string;
    stagedPatch: string;
    includeBranch?: boolean;
    modelSelection: ModelSelection;
    policy?: TextGenerationPolicy | undefined;
  }) => Effect.Effect<
    { subject: string; body: string; branch?: string | undefined },
    TextGenerationError
  >;
  generatePrContent: (input: {
    cwd: string;
    baseBranch: string;
    headBranch: string;
    commitSummary: string;
    diffSummary: string;
    diffPatch: string;
    modelSelection: ModelSelection;
    policy?: TextGenerationPolicy | undefined;
  }) => Effect.Effect<{ title: string; body: string }, TextGenerationError>;
  generateBranchName: (input: {
    cwd: string;
    message: string;
    modelSelection: ModelSelection;
  }) => Effect.Effect<{ branch: string }, TextGenerationError>;
  generateThreadTitle: (input: {
    cwd: string;
    message: string;
    modelSelection: ModelSelection;
  }) => Effect.Effect<{ title: string }, TextGenerationError>;
  generateIssueContent: (input: {
    cwd: string;
    mode: "polish" | "title";
    rough?: string;
    body?: string;
    currentTitle?: string;
    modelSelection: ModelSelection;
  }) => Effect.Effect<{ title: string; body?: string }, TextGenerationError>;
}

type FakePullRequest = NonNullable<FakeGhScenario["pullRequest"]>;

function normalizeFakePullRequestSummary(raw: unknown): GitHubPullRequestSummary | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const record = raw as Record<string, unknown>;
  const number = record.number;
  const title = record.title;
  const url = record.url;
  const baseRefName = record.baseRefName;
  const headRefName = record.headRefName;
  const headRepository =
    typeof record.headRepository === "object" && record.headRepository !== null
      ? (record.headRepository as Record<string, unknown>)
      : null;
  const headRepositoryOwner =
    typeof record.headRepositoryOwner === "object" && record.headRepositoryOwner !== null
      ? (record.headRepositoryOwner as Record<string, unknown>)
      : null;

  if (
    typeof number !== "number" ||
    typeof title !== "string" ||
    typeof url !== "string" ||
    typeof baseRefName !== "string" ||
    typeof headRefName !== "string"
  ) {
    return null;
  }

  const state =
    typeof record.state === "string"
      ? record.state === "OPEN" || record.state === "open"
        ? "open"
        : record.state === "CLOSED" || record.state === "closed"
          ? "closed"
          : "merged"
      : undefined;
  const isCrossRepository =
    typeof record.isCrossRepository === "boolean" ? record.isCrossRepository : undefined;
  const headRepositoryNameWithOwner =
    typeof record.headRepositoryNameWithOwner === "string"
      ? record.headRepositoryNameWithOwner
      : typeof headRepository?.nameWithOwner === "string"
        ? headRepository.nameWithOwner
        : undefined;
  const headRepositoryOwnerLogin =
    typeof record.headRepositoryOwnerLogin === "string"
      ? record.headRepositoryOwnerLogin
      : typeof headRepositoryOwner?.login === "string"
        ? headRepositoryOwner.login
        : undefined;

  return {
    number,
    title,
    url,
    baseRefName,
    headRefName,
    ...(state ? { state } : {}),
    ...(isCrossRepository !== undefined ? { isCrossRepository } : {}),
    ...(headRepositoryNameWithOwner ? { headRepositoryNameWithOwner } : {}),
    ...(headRepositoryOwnerLogin ? { headRepositoryOwnerLogin } : {}),
  };
}

function runGitSyncForFakeGh(cwd: string, args: readonly string[]): void {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
  });
  if (result.status === 0) {
    return;
  }
  throw new GitHubCliError({
    operation: "execute",
    detail: `Failed to simulate gh checkout with git ${args.join(" ")}: ${result.stderr?.trim() || "unknown error"}`,
  });
}

function isGitHubCliError(error: unknown): error is GitHubCliError {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    (error as { _tag?: unknown })._tag === "GitHubCliError"
  );
}

function makeTempDir(
  prefix: string,
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Scope.Scope> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.makeTempDirectoryScoped({ prefix });
  });
}

function removePath(
  targetPath: string,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.remove(targetPath, { recursive: true, force: true });
  });
}

function makeDirectory(
  dirPath: string,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.makeDirectory(dirPath, { recursive: true });
  });
}

function runGit(
  cwd: string,
  args: readonly string[],
  allowNonZeroExit = false,
): Effect.Effect<
  {
    readonly exitCode: GitVcsDriver.ExecuteGitResult["exitCode"];
    readonly stdout: string;
    readonly stderr: string;
  },
  GitCommandError,
  GitVcsDriver.GitVcsDriver
> {
  return Effect.gen(function* () {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* git.execute({
      operation: "GitManager.test.runGit",
      cwd,
      args,
      allowNonZeroExit,
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  });
}

function initRepo(
  cwd: string,
): Effect.Effect<
  void,
  PlatformError.PlatformError | GitCommandError,
  FileSystem.FileSystem | Scope.Scope | GitVcsDriver.GitVcsDriver
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* runGit(cwd, ["init", "--initial-branch=main"]);
    yield* configureTestGitCommitIdentity(cwd, runGit);
    yield* fs.writeFileString(path.join(cwd, "README.md"), "hello\n");
    yield* runGit(cwd, ["add", "README.md"]);
    yield* runGit(cwd, ["commit", "-m", "Initial commit"]);
  });
}

/** The `stagedRevision` a Staged changes review shows the user. */
function readStagedRevision(cwd: string) {
  return Effect.gen(function* () {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const review = yield* readGitLocalChanges(git.execute, { cwd });
    return review.stagedRevision!;
  }).pipe(Effect.provide(WorkspaceAccessPolicyLayer(undefined)));
}

function createBareRemote(): Effect.Effect<
  string,
  PlatformError.PlatformError | GitCommandError,
  FileSystem.FileSystem | Scope.Scope | GitVcsDriver.GitVcsDriver
> {
  return Effect.gen(function* () {
    const remoteDir = yield* makeTempDir("ryco-git-remote-");
    yield* runGit(remoteDir, ["init", "--bare"]);
    return remoteDir;
  });
}

function configureRemote(
  cwd: string,
  remoteName: string,
  remotePath: string,
  fetchNamespace: string,
): Effect.Effect<void, GitCommandError, GitVcsDriver.GitVcsDriver> {
  return Effect.gen(function* () {
    yield* runGit(cwd, ["config", `remote.${remoteName}.url`, remotePath]);
    yield* runGit(cwd, [
      "config",
      "--replace-all",
      `remote.${remoteName}.fetch`,
      `+refs/heads/*:refs/remotes/${fetchNamespace}/*`,
    ]);
  });
}

function createTextGeneration(overrides: Partial<FakeGitTextGeneration> = {}): TextGenerationShape {
  const implementation: FakeGitTextGeneration = {
    generateCommitMessage: (input) =>
      Effect.succeed({
        subject: "Implement stacked git actions",
        body: "",
        ...(input.includeBranch ? { branch: "feature/implement-stacked-git-actions" } : {}),
      }),
    generatePrContent: () =>
      Effect.succeed({
        title: "Add stacked git actions",
        body: "## Summary\n- Add stacked git workflow\n\n## Testing\n- Not run",
      }),
    generateBranchName: () =>
      Effect.succeed({
        branch: "update-workflow",
      }),
    generateThreadTitle: () =>
      Effect.succeed({
        title: "Update workflow",
      }),
    generateIssueContent: () =>
      Effect.succeed({
        title: "Implement stacked git actions",
        body: "## Summary",
      }),
    ...overrides,
  };

  return {
    generateCommitMessage: (input) =>
      implementation.generateCommitMessage(input).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation: "generateCommitMessage",
              detail: "fake text generation failed",
              ...(cause !== undefined ? { cause } : {}),
            }),
        ),
      ),
    generatePrContent: (input) =>
      implementation.generatePrContent(input).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation: "generatePrContent",
              detail: "fake text generation failed",
              ...(cause !== undefined ? { cause } : {}),
            }),
        ),
      ),
    generateBranchName: (input) =>
      implementation.generateBranchName(input).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation: "generateBranchName",
              detail: "fake text generation failed",
              ...(cause !== undefined ? { cause } : {}),
            }),
        ),
      ),
    generateThreadTitle: (input) =>
      implementation.generateThreadTitle(input).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation: "generateThreadTitle",
              detail: "fake text generation failed",
              ...(cause !== undefined ? { cause } : {}),
            }),
        ),
      ),
    generateIssueContent: (input) =>
      implementation.generateIssueContent(input).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation: "generateIssueContent",
              detail: "fake text generation failed",
              ...(cause !== undefined ? { cause } : {}),
            }),
        ),
      ),
    answerSideQuestion: () => Effect.die("Unexpected side question"),
    summarizeWorkspaceChanges: () => Effect.die("Unexpected workspace change summary"),
  };
}

function createGitHubCliWithFakeGh(scenario: FakeGhScenario = {}): {
  service: GitHubCliShape;
  ghCalls: string[];
  createdPrBodies: string[];
} {
  const prListQueue = [...(scenario.prListSequence ?? [])];
  const prListQueueByHeadSelector = new Map(
    Object.entries(scenario.prListSequenceByHeadSelector ?? {}).map(([headSelector, values]) => [
      headSelector,
      [...values],
    ]),
  );
  const ghCalls: string[] = [];
  const createdPrBodies: string[] = [];

  const execute: GitHubCliShape["execute"] = (input) => {
    const args = [...input.args];
    ghCalls.push(args.join(" "));

    if (scenario.failWith) {
      return Effect.fail(scenario.failWith);
    }

    if (args[0] === "pr" && args[1] === "list") {
      const headSelectorIndex = args.findIndex((value) => value === "--head");
      const headSelector =
        headSelectorIndex >= 0 && headSelectorIndex < args.length - 1
          ? args[headSelectorIndex + 1]
          : undefined;
      const repositoryListFailure =
        typeof scenario.failRepositoryListWith === "function"
          ? scenario.failRepositoryListWith()
          : scenario.failRepositoryListWith;
      if (headSelector === undefined && repositoryListFailure) {
        return Effect.fail(repositoryListFailure);
      }
      const mappedQueue =
        typeof headSelector === "string"
          ? prListQueueByHeadSelector.get(headSelector)?.shift()
          : undefined;
      const mappedStdout =
        typeof headSelector === "string"
          ? scenario.prListByHeadSelector?.[headSelector]
          : undefined;
      const stdout = (mappedQueue ?? mappedStdout ?? prListQueue.shift() ?? "[]") + "\n";
      return Effect.succeed(fakeGhOutput(stdout));
    }

    if (args[0] === "pr" && args[1] === "create") {
      return Effect.succeed(
        fakeGhOutput(
          (scenario.createdPrUrl ?? "https://github.com/pingdotgg/codething-mvp/pull/101") + "\n",
        ),
      );
    }

    if (args[0] === "pr" && args[1] === "view") {
      const pullRequest: FakePullRequest = scenario.pullRequest ?? {
        number: 101,
        title: "Pull request",
        url: "https://github.com/pingdotgg/codething-mvp/pull/101",
        baseRefName: "main",
        headRefName: "feature/pull-request",
        state: "open",
      };
      return Effect.succeed(
        fakeGhOutput(
          JSON.stringify({
            ...pullRequest,
            ...(pullRequest.headRepositoryNameWithOwner
              ? {
                  headRepository: {
                    nameWithOwner: pullRequest.headRepositoryNameWithOwner,
                  },
                }
              : {}),
            ...(pullRequest.headRepositoryOwnerLogin
              ? {
                  headRepositoryOwner: {
                    login: pullRequest.headRepositoryOwnerLogin,
                  },
                }
              : {}),
          }) + "\n",
        ),
      );
    }

    if (args[0] === "pr" && args[1] === "checkout") {
      return Effect.try({
        try: () => {
          const headBranch = scenario.pullRequest?.headRefName;
          if (headBranch) {
            const existingBranch = spawnSync(
              "git",
              ["show-ref", "--verify", "--quiet", `refs/heads/${headBranch}`],
              {
                cwd: input.cwd,
                encoding: "utf8",
              },
            );
            if (existingBranch.status === 0) {
              runGitSyncForFakeGh(input.cwd, ["checkout", headBranch]);
            } else {
              runGitSyncForFakeGh(input.cwd, ["checkout", "-b", headBranch]);
            }
          }
          return fakeGhOutput("");
        },
        catch: (error) =>
          isGitHubCliError(error)
            ? error
            : new GitHubCliError({
                operation: "execute",
                detail:
                  error instanceof Error
                    ? `Failed to simulate gh checkout: ${error.message}`
                    : "Failed to simulate gh checkout.",
              }),
      });
    }

    if (args[0] === "repo" && args[1] === "view") {
      const repository = args[2];
      if (typeof repository === "string" && args.includes("nameWithOwner,url,sshUrl")) {
        const cloneUrls = scenario.repositoryCloneUrls?.[repository];
        if (!cloneUrls) {
          return Effect.fail(
            new GitHubCliError({
              operation: "execute",
              detail: `Unexpected repository lookup: ${repository}`,
            }),
          );
        }
        return Effect.succeed(
          fakeGhOutput(
            JSON.stringify({
              nameWithOwner: repository,
              url: cloneUrls.url,
              sshUrl: cloneUrls.sshUrl,
            }) + "\n",
          ),
        );
      }
      return Effect.succeed(fakeGhOutput(`${scenario.defaultBranch ?? "main"}\n`));
    }

    return Effect.fail(
      new GitHubCliError({
        operation: "execute",
        detail: `Unexpected gh command: ${args.join(" ")}`,
      }),
    );
  };

  return {
    service: {
      credentialFingerprint: () => Effect.succeed(null),
      getPullRequestFilesViewed: () => Effect.die("unused"),
      setPullRequestFileViewed: () => Effect.die("unused"),
      deleteBranch: () => Effect.die("unused"),
      getPullRequestTarget: () => Effect.die("unused"),
      getPullRequestActivity: () => Effect.die("unused"),
      getPullRequestReviewThread: () => Effect.die("unused"),
      replyToPullRequestReviewThread: () => Effect.die("unused"),
      setPullRequestReviewThreadResolved: () => Effect.die("unused"),
      updatePullRequestComment: () => Effect.die("unused"),
      submitPullRequestReview: () => Effect.die("unused"),
      updatePullRequest: () => Effect.die("unused"),
      getPullRequestFileContents: () => Effect.die("unused"),
      execute,
      // Lists (the change request index and branch lookups read summary rows)
      // answer from the same `pr list` scenarios, logged as the `gh pr list`
      // call each one stands for, and decode the way gh's list output does.
      listPullRequests: (input) =>
        execute({
          cwd: input.cwd,
          args: [
            "pr",
            "list",
            ...(input.headSelector ? ["--head", input.headSelector] : []),
            "--state",
            input.state,
            "--limit",
            String(input.limit ?? 20),
            "--json",
            formatGitHubJsonFields(
              input.fields === "summary"
                ? GITHUB_PULL_REQUEST_SUMMARY_LIST_JSON_FIELDS
                : GITHUB_PULL_REQUEST_LIST_JSON_FIELDS,
            ),
          ],
        }).pipe(
          Effect.flatMap((result) => {
            const decoded = decodeGitHubPullRequestListJson(result.stdout.trim() || "[]");
            return Result.isSuccess(decoded)
              ? Effect.succeed(decoded.success.map((summary) => ({ summary, stackSummary: null })))
              : Effect.fail(
                  new GitHubCliError({
                    operation: "listPullRequests",
                    detail: "Invalid fake pull request list JSON.",
                  }),
                );
          }),
        ),
      searchInvolvedPullRequests: () => Effect.die("unused"),
      getLinkStates: () => Effect.die("unused"),
      listOpenPullRequests: (input) =>
        execute({
          cwd: input.cwd,
          args: [
            "pr",
            "list",
            "--head",
            input.headSelector,
            "--state",
            "open",
            "--limit",
            String(input.limit ?? 1),
            "--json",
            formatGitHubJsonFields(GITHUB_PULL_REQUEST_SUMMARY_JSON_FIELDS),
          ],
        }).pipe(
          Effect.map((result) => JSON.parse(result.stdout) as unknown[]),
          Effect.map((raw) =>
            raw
              .map((entry) => normalizeFakePullRequestSummary(entry))
              .filter((entry): entry is GitHubPullRequestSummary => entry !== null),
          ),
        ),
      createPullRequest: (input) =>
        Effect.sync(() => {
          createdPrBodies.push(fs.readFileSync(input.bodyFile, "utf8"));
        }).pipe(
          Effect.andThen(
            execute({
              cwd: input.cwd,
              args: [
                "pr",
                "create",
                "--base",
                input.baseBranch,
                "--head",
                input.headSelector,
                "--title",
                input.title,
                "--body-file",
                input.bodyFile,
                ...(input.draft ? ["--draft"] : []),
              ],
            }),
          ),
          Effect.asVoid,
        ),
      getDefaultBranch: (input) =>
        execute({
          cwd: input.cwd,
          args: ["repo", "view", "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"],
        }).pipe(
          Effect.map((result) => {
            const value = result.stdout.trim();
            return value.length > 0 ? value : null;
          }),
        ),
      getPullRequest: (input) =>
        execute({
          cwd: input.cwd,
          args: [
            "pr",
            "view",
            input.reference,
            "--json",
            formatGitHubJsonFields(GITHUB_PULL_REQUEST_SUMMARY_JSON_FIELDS),
          ],
        }).pipe(Effect.map((result) => JSON.parse(result.stdout) as GitHubPullRequestSummary)),
      getRepositoryCloneUrls: (input) =>
        execute({
          cwd: input.cwd,
          args: ["repo", "view", input.repository, "--json", "nameWithOwner,url,sshUrl"],
        }).pipe(Effect.map((result) => JSON.parse(result.stdout))),
      createRepository: (input) =>
        Effect.fail(
          new GitHubCliError({
            operation: "createRepository",
            detail: `Unexpected repository create: ${input.repository}`,
          }),
        ),
      checkoutPullRequest: (input) =>
        execute({
          cwd: input.cwd,
          args: ["pr", "checkout", input.reference, ...(input.force ? ["--force"] : [])],
        }).pipe(Effect.asVoid),
      listIssues: () =>
        Effect.fail(new GitHubCliError({ operation: "listIssues", detail: "stub" })),
      getIssue: () => Effect.fail(new GitHubCliError({ operation: "getIssue", detail: "stub" })),
      searchIssues: () =>
        Effect.fail(new GitHubCliError({ operation: "searchIssues", detail: "stub" })),
      searchPullRequests: () =>
        Effect.fail(new GitHubCliError({ operation: "searchPullRequests", detail: "stub" })),
      getPullRequestDetail: () =>
        Effect.fail(new GitHubCliError({ operation: "getPullRequestDetail", detail: "stub" })),
      getPullRequestStack: () =>
        Effect.fail(new GitHubCliError({ operation: "getPullRequestStack", detail: "stub" })),
      getPullRequestStackSummaries: () =>
        Effect.sync(() => ghCalls.push("getPullRequestStackSummaries")).pipe(
          Effect.andThen(
            Effect.fail(
              new GitHubCliError({ operation: "getPullRequestStackSummaries", detail: "stub" }),
            ),
          ),
        ),
      getRepositoryMergeCapabilities: () =>
        Effect.fail(
          new GitHubCliError({ operation: "getRepositoryMergeCapabilities", detail: "stub" }),
        ),
      getPullRequestRequiredChecks: () =>
        Effect.fail(
          new GitHubCliError({ operation: "getPullRequestRequiredChecks", detail: "stub" }),
        ),
      getPullRequestWatchFingerprint: () => Effect.die("unused"),
      mergePullRequestAsync: () =>
        Effect.fail(new GitHubCliError({ operation: "mergePullRequestAsync", detail: "stub" })),
      getPullRequestDiff: () =>
        Effect.fail(new GitHubCliError({ operation: "getPullRequestDiff", detail: "stub" })),
      createIssue: () =>
        Effect.fail(new GitHubCliError({ operation: "createIssue", detail: "stub" })),
      addIssueComment: () =>
        Effect.fail(new GitHubCliError({ operation: "addIssueComment", detail: "stub" })),
      addPullRequestComment: () =>
        Effect.fail(new GitHubCliError({ operation: "addPullRequestComment", detail: "stub" })),
      addReaction: () =>
        Effect.fail(new GitHubCliError({ operation: "addReaction", detail: "stub" })),
      removeReaction: () =>
        Effect.fail(new GitHubCliError({ operation: "removeReaction", detail: "stub" })),
      getCommentReactionGroups: () =>
        Effect.fail(new GitHubCliError({ operation: "getCommentReactionGroups", detail: "stub" })),
      listLabels: () =>
        Effect.fail(new GitHubCliError({ operation: "listLabels", detail: "stub" })),
      listAssignees: () =>
        Effect.fail(new GitHubCliError({ operation: "listAssignees", detail: "stub" })),
      listWorkflowRuns: () =>
        Effect.fail(new GitHubCliError({ operation: "listWorkflowRuns", detail: "stub" })),
      getPullRequestWorkflowContext: () =>
        Effect.fail(
          new GitHubCliError({ operation: "getPullRequestWorkflowContext", detail: "stub" }),
        ),
      listWorkflowRunJobs: () =>
        Effect.fail(new GitHubCliError({ operation: "listWorkflowRunJobs", detail: "stub" })),
      getWorkflowJobLog: () =>
        Effect.fail(new GitHubCliError({ operation: "getWorkflowJobLog", detail: "stub" })),
      rerunFailedWorkflowJobs: () =>
        Effect.fail(new GitHubCliError({ operation: "rerunFailedWorkflowJobs", detail: "stub" })),
      rerunWorkflowJob: () =>
        Effect.fail(new GitHubCliError({ operation: "rerunWorkflowJob", detail: "stub" })),
    },
    ghCalls,
    createdPrBodies,
  };
}

function runStackedAction(
  manager: GitManagerShape,
  input: {
    cwd: string;
    action: "commit" | "push" | "create_pr" | "commit_push" | "commit_push_pr";
    actionId?: string;
    commitMessage?: string;
    featureBranch?: boolean;
    filePaths?: readonly string[];
    stagedOnly?: { readonly expectedRevision: string };
    linkedIssueNumbers?: readonly number[];
    prTitle?: string;
    prBody?: string;
    prDraft?: boolean;
    allowDirtyWorkingTree?: boolean;
  },
  options?: Parameters<GitManagerShape["runStackedAction"]>[1],
) {
  return manager.runStackedAction(
    {
      ...input,
      actionId: input.actionId ?? "test-action-id",
    },
    options,
  );
}

function resolvePullRequest(manager: GitManagerShape, input: { cwd: string; reference: string }) {
  return manager.resolvePullRequest(input);
}

function preparePullRequestThread(
  manager: GitManagerShape,
  input: GitPreparePullRequestThreadInput,
  options?: Parameters<GitManagerShape["preparePullRequestThread"]>[1],
) {
  return manager.preparePullRequestThread(input, options);
}

function makeManager(input?: {
  worktreeBranchPrefix?: string;
  ghScenario?: FakeGhScenario;
  textGeneration?: Partial<FakeGitTextGeneration>;
  /** Replaces the fake text generation service whole (e.g. with the real router). */
  textGenerationService?: TextGenerationShape;
  setupScriptRunner?: ProjectSetupScriptRunnerShape;
  settingsPatch?: ServerSettingsPatch;
  project?: OrchestrationProjectShell;
  /** Route through the production registry, which detects the provider from git remotes. */
  detectSourceControlFromRemotes?: boolean;
  /** Wrap the provider in the forge rate-limit guards, as the production registry does. */
  guardForgeRateLimits?: boolean;
  /** Wraps every git command the manager's driver runs (observe, delay or replace it). */
  gitExecute?: (
    input: GitVcsDriver.ExecuteGitInput,
    execute: GitVcsDriver.GitVcsDriverShape["execute"],
  ) => ReturnType<GitVcsDriver.GitVcsDriverShape["execute"]>;
  importGitWritingPolicy?: MakeGitManagerOptions["importGitWritingPolicy"];
}) {
  const {
    service: gitHubCli,
    ghCalls,
    createdPrBodies,
  } = createGitHubCliWithFakeGh(input?.ghScenario);
  const textGeneration =
    input?.textGenerationService ?? createTextGeneration(input?.textGeneration);
  const ServerConfigLayer = ServerConfig.layerTest(process.cwd(), {
    prefix: "ryco-git-manager-test-",
  });

  let settingsReads = 0;
  const projectLookups: Array<string> = [];
  const serverSettingsLayer = Layer.effect(
    ServerSettingsService,
    Effect.gen(function* () {
      const settings = yield* ServerSettingsService;
      return {
        ...settings,
        getSettings: settings.getSettings.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              settingsReads++;
            }),
          ),
        ),
      };
    }),
  ).pipe(
    Layer.provide(
      ServerSettingsService.layerTest({
        worktreeBranchPrefix: input?.worktreeBranchPrefix ?? "ryco",
        ...input?.settingsPatch,
      }),
    ),
  );
  const projectLayer = Layer.mock(ProjectionSnapshotQuery)({
    getProjectShellById: (id) =>
      Effect.sync(() => {
        projectLookups.push(id);
        return input?.project?.id === id ? Option.some(input.project) : Option.none();
      }),
    getActiveProjectByWorkspaceRoot: (cwd) =>
      Effect.sync(() => {
        projectLookups.push(cwd);
        return input?.project?.workspaceRoot === cwd
          ? Option.some({ ...input.project, deletedAt: null })
          : Option.none();
      }),
  });

  const gitExecute = input?.gitExecute;
  const vcsDriverLayer = (
    gitExecute
      ? Layer.effect(
          GitVcsDriver.GitVcsDriver,
          Effect.gen(function* () {
            const base = yield* makeGitVcsDriverCore();
            return GitVcsDriver.GitVcsDriver.of(
              yield* makeGitVcsDriverCore({
                executeOverride: (command) => gitExecute(command, base.execute),
              }),
            );
          }),
        )
      : GitVcsDriver.layer
  ).pipe(
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(ServerConfigLayer),
  );
  // The detecting registry shares the memoized `vcsDriverLayer`; only the driver registry is extra.
  const sourceControlRegistryLayer = Layer.effect(
    SourceControlProviderRegistry.SourceControlProviderRegistry,
    GitHubSourceControlProvider.make().pipe(
      Effect.flatMap((provider) =>
        input?.detectSourceControlFromRemotes
          ? SourceControlProviderRegistry.makeWithProviders([
              {
                kind: "github",
                provider: input.guardForgeRateLimits
                  ? withForgeRateLimitGuards(provider)
                  : provider,
                discovery: githubDiscovery,
              },
            ])
          : Effect.succeed(
              SourceControlProviderRegistry.SourceControlProviderRegistry.of({
                get: () => Effect.succeed(provider),
                detectProviderFromRemoteUrl: () => null,
                resolveHandle: () => Effect.succeed({ provider, context: null }),
                resolve: () => Effect.succeed(provider),
                discover: Effect.succeed([]),
              }),
            ),
      ),
      Effect.provide(Layer.succeed(GitHubCli, gitHubCli)),
    ),
  ).pipe(Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provideMerge(vcsDriverLayer))));

  const managerLayer = Layer.mergeAll(
    Layer.succeed(TextGeneration, textGeneration),
    Layer.succeed(
      ProjectSetupScriptRunner,
      input?.setupScriptRunner ?? {
        runForThread: () => Effect.succeed({ status: "no-script" as const }),
      },
    ),
    vcsDriverLayer,
    serverSettingsLayer,
    projectLayer,
  ).pipe(Layer.provideMerge(sourceControlRegistryLayer), Layer.provideMerge(NodeServices.layer));

  return makeGitManager(
    input?.importGitWritingPolicy ? { importGitWritingPolicy: input.importGitWritingPolicy } : {},
  ).pipe(
    Effect.provide(managerLayer),
    Effect.map((manager) => ({
      manager,
      ghCalls,
      createdPrBodies,
      projectLookups,
      settingsReadCount: () => settingsReads,
    })),
  );
}

const asThreadId = (threadId: string) => threadId as ThreadId;

function preferenceProject(workspaceRoot: string): OrchestrationProjectShell {
  return {
    id: ProjectId.make("pr-preferences"),
    title: "PR preferences",
    workspaceRoot,
    projectMetadataDir: ".ryco",
    repositoryIdentity: null,
    defaultModelSelection: null,
    customSystemPrompt: null,
    customAvatarContentHash: null,
    preferredRemoteName: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makePreferencePullRequestFixture(repositorySubmodules?: "top-level") {
  return Effect.gen(function* () {
    const repoDir = yield* makeTempDir("ryco-pr-preferences-");
    yield* initRepo(repoDir);
    const originDir = yield* createBareRemote();
    const forkDir = yield* createBareRemote();
    yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
    yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
    yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
    yield* runGit(repoDir, ["checkout", "-b", "preference-source"]);
    fs.writeFileSync(path.join(repoDir, "preference.txt"), "fixture checkout\n");
    if (repositorySubmodules) {
      fs.writeFileSync(
        path.join(repoDir, "ryco.json"),
        JSON.stringify({ worktreeSubmodules: repositorySubmodules }),
      );
      fs.writeFileSync(
        path.join(repoDir, ".gitmodules"),
        '[submodule "fixture"]\npath = modules/fixture\nurl = /nonexistent/fixture\n',
      );
      yield* runGit(repoDir, ["add", "ryco.json", ".gitmodules"]);
    }
    yield* runGit(repoDir, ["add", "preference.txt"]);
    yield* runGit(repoDir, ["commit", "-m", "Preference fixture"]);
    yield* runGit(repoDir, ["push", "fork-seed", "HEAD:main"]);
    yield* runGit(repoDir, ["checkout", "main"]);
    const project = preferenceProject(fs.realpathSync(repoDir));
    const ghScenario: FakeGhScenario = {
      pullRequest: {
        number: 991,
        title: "Preference PR",
        url: "https://example.com/pull/991",
        baseRefName: "main",
        headRefName: "main",
        state: "open",
        isCrossRepository: true,
        headRepositoryNameWithOwner: "fixture/repo",
        headRepositoryOwnerLogin: "fixture",
      },
      repositoryCloneUrls: { "fixture/repo": { url: forkDir, sshUrl: forkDir } },
    };
    return {
      repoDir: project.workspaceRoot,
      project,
      ghScenario,
      worktreesDir: path.join(project.workspaceRoot, ".ryco", "worktrees"),
    };
  });
}

const GitManagerTestLayer = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ryco-git-manager-test-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(GitManagerTestLayer)("GitManager", (it) => {
  it.effect("counts a pull request checkout as work a restart waits for", () =>
    Effect.gen(function* () {
      const fixture = yield* makePreferencePullRequestFixture();
      const restartWork = makeRestartSensitiveWork();
      // Its fetches and its worktree run past the counted git workflow; the setup script starts
      // once they are done, still inside the checkout.
      const countedAtSetup: Array<number> = [];
      const { manager } = yield* makeManager({
        ghScenario: fixture.ghScenario,
        project: fixture.project,
        settingsPatch: { runSetupScript: true },
        setupScriptRunner: {
          runForThread: () =>
            restartWork.count.pipe(
              Effect.map((count) => {
                countedAtSetup.push(count);
                return { status: "no-script" as const };
              }),
            ),
        },
      }).pipe(Effect.provideService(RestartSensitiveWork, restartWork));
      const result = yield* preparePullRequestThread(manager, {
        cwd: fixture.repoDir,
        reference: "991",
        mode: "worktree",
        worktreesDir: fixture.worktreesDir,
        threadId: asThreadId("pr-restart-work"),
        projectId: fixture.project.id,
      });
      expect(result.worktreePath).not.toBeNull();
      expect(countedAtSetup).toEqual([1]);
      expect(yield* restartWork.count).toBe(0);
    }),
  );

  it.effect(
    "PR preferences: resolved project submodule policy survives by-root and explicit creation",
    () =>
      Effect.gen(function* () {
        for (const byRoot of [true, false]) {
          const fixture = yield* makePreferencePullRequestFixture("top-level");
          const setupCalls: ProjectSetupScriptRunnerInput[] = [];
          const { manager, settingsReadCount, projectLookups } = yield* makeManager({
            ghScenario: fixture.ghScenario,
            project: fixture.project,
            settingsPatch: {
              worktreeSubmodules: "recursive",
              projectWorktreeSubmodules: { [fixture.project.id]: "none" },
              runSetupScript: true,
              projectPreferences: {
                [fixture.project.id]: {
                  worktreeBranchPrefix: "project/policy",
                  runSetupScript: false,
                },
              },
            },
            setupScriptRunner: {
              runForThread: (input) =>
                Effect.sync(() => {
                  setupCalls.push(input);
                  return { status: "no-script" as const };
                }),
            },
          });
          const result = yield* preparePullRequestThread(manager, {
            cwd: fixture.repoDir,
            reference: "991",
            mode: "worktree",
            worktreesDir: fixture.worktreesDir,
            threadId: asThreadId("pr-policy-worker"),
            ...(byRoot ? {} : { projectId: fixture.project.id }),
          });
          expect(result.branch).toBe("project/policy/pr-991/main");
          expect(result.submoduleInitialization).toMatchObject({
            mode: "none",
            source: "project",
            status: "skipped",
          });
          expect(
            JSON.parse(fs.readFileSync(path.join(result.worktreePath!, "ryco.json"), "utf8")),
          ).toEqual({ worktreeSubmodules: "top-level" });
          expect(setupCalls).toHaveLength(0);
          expect(settingsReadCount()).toBe(1);
          expect(projectLookups).toEqual([byRoot ? fixture.repoDir : fixture.project.id]);
        }
      }),
  );
  for (const test of [
    {
      name: "inherited enabled",
      nodeSetup: true,
      overrides: {},
      prefix: "node/tasks",
      setup: true,
      byRoot: false,
    },
    {
      name: "inherited disabled by root",
      nodeSetup: false,
      overrides: {},
      prefix: "node/tasks",
      setup: false,
      byRoot: true,
    },
    {
      name: "project disabled",
      nodeSetup: true,
      overrides: { worktreeBranchPrefix: "project/tasks", runSetupScript: false },
      prefix: "project/tasks",
      setup: false,
      byRoot: false,
    },
    {
      name: "project enabled",
      nodeSetup: false,
      overrides: { worktreeBranchPrefix: "project/tasks", runSetupScript: true },
      prefix: "project/tasks",
      setup: true,
      byRoot: false,
    },
    {
      name: "explicit empty project prefix",
      nodeSetup: true,
      overrides: { worktreeBranchPrefix: "", runSetupScript: true },
      prefix: "",
      setup: true,
      byRoot: false,
    },
  ]) {
    it.effect(
      `PR preferences: ${test.name} uses effective prefix/setup and preserves existing attachments`,
      () =>
        Effect.gen(function* () {
          const fixture = yield* makePreferencePullRequestFixture();
          const setupCalls: ProjectSetupScriptRunnerInput[] = [];
          const { manager, settingsReadCount, projectLookups } = yield* makeManager({
            ghScenario: fixture.ghScenario,
            project: fixture.project,
            settingsPatch: {
              worktreeBranchPrefix: "node/tasks",
              runSetupScript: test.nodeSetup,
              projectPreferences: { [fixture.project.id]: test.overrides },
            },
            setupScriptRunner: {
              runForThread: (input) =>
                Effect.sync(() => {
                  expect(
                    fs.readFileSync(path.join(input.worktreePath, "preference.txt"), "utf8"),
                  ).toBe("fixture checkout\n");
                  setupCalls.push(input);
                  return { status: "no-script" as const };
                }),
            },
          });
          const input: GitPreparePullRequestThreadInput = {
            cwd: fixture.repoDir,
            reference: "991",
            mode: "worktree",
            worktreesDir: fixture.worktreesDir,
            threadId: asThreadId("pr-worker"),
            ...(test.byRoot ? {} : { projectId: fixture.project.id }),
          };
          const result = yield* preparePullRequestThread(manager, input);
          expect(result.branch).toBe(`${test.prefix ? `${test.prefix}/` : ""}pr-991/main`);
          expect(path.dirname(result.worktreePath!)).toBe(fs.realpathSync(fixture.worktreesDir));
          expect(path.basename(result.worktreePath!)).toMatch(/^[a-f0-9]{4}_preference-pr$/);
          expect(setupCalls).toHaveLength(test.setup ? 1 : 0);
          if (test.setup)
            expect(setupCalls[0]).toEqual({
              threadId: "pr-worker",
              projectId: fixture.project.id,
              projectCwd: fixture.repoDir,
              worktreePath: result.worktreePath,
            });
          expect(settingsReadCount()).toBe(1);
          expect(projectLookups).toEqual([test.byRoot ? fixture.repoDir : fixture.project.id]);
          const reused = yield* preparePullRequestThread(manager, input);
          expect(reused.branch).toBe(result.branch);
          expect(reused.worktreePath).toBe(result.worktreePath);
          expect(setupCalls).toHaveLength(test.setup ? 1 : 0);
          expect((yield* runGit(fixture.repoDir, ["branch", "--show-current"])).stdout.trim()).toBe(
            "main",
          );
        }),
    );
  }

  it.effect(
    "PR preferences: uses one server-owned snapshot and preserves explicit setup destination/path choices",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makePreferencePullRequestFixture();
        const setupCalls: ProjectSetupScriptRunnerInput[] = [];
        const { manager, settingsReadCount, projectLookups } = yield* makeManager({
          ghScenario: fixture.ghScenario,
          project: preferenceProject("/unavailable-ambient-project"),
          settingsPatch: { worktreeBranchPrefix: "ambient", runSetupScript: false },
          setupScriptRunner: {
            runForThread: (input) =>
              Effect.sync(() => {
                setupCalls.push(input);
                return { status: "no-script" as const };
              }),
          },
        });
        const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
          projectPreferences: {
            [fixture.project.id]: { worktreeBranchPrefix: "snapshot", runSetupScript: true },
          },
        });
        const options = { preferencesSnapshot: { project: fixture.project, settings } };
        const result = yield* preparePullRequestThread(
          manager,
          {
            cwd: fixture.repoDir,
            projectId: fixture.project.id,
            reference: "991",
            mode: "worktree",
            worktreesDir: fixture.worktreesDir,
          },
          options,
        );
        expect(result.branch).toBe("snapshot/pr-991/main");
        expect(result.worktreePath?.startsWith(fixture.worktreesDir)).toBe(true);
        // No supplied thread ID means no setup terminal owner, even when setup inherits true.
        expect(setupCalls).toHaveLength(0);
        expect(settingsReadCount()).toBe(0);
        expect(projectLookups).toEqual([]);
        const local = yield* preparePullRequestThread(
          manager,
          {
            cwd: fixture.repoDir,
            projectId: fixture.project.id,
            reference: "991",
            mode: "local",
            threadId: asThreadId("explicit-local-thread"),
          },
          options,
        );
        expect(local.worktreePath).toBeNull();
        expect(setupCalls).toHaveLength(0);
        expect(settingsReadCount()).toBe(0);
        expect(projectLookups).toEqual([]);
      }),
  );

  it.effect(
    "PR preferences: rejects deleted or mismatched explicit projects before provider/Git mutation",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-pr-preferences-authority-");
        const otherRepoDir = yield* makeTempDir("ryco-pr-preferences-other-");
        yield* initRepo(repoDir);
        for (const project of [undefined, preferenceProject(fs.realpathSync(otherRepoDir))]) {
          const { manager, ghCalls } = yield* makeManager(project ? { project } : {});
          const result = yield* preparePullRequestThread(manager, {
            cwd: repoDir,
            projectId: ProjectId.make("pr-preferences"),
            reference: "991",
            mode: "worktree",
            threadId: asThreadId("pr-worker"),
          }).pipe(Effect.result);
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure")
            expect(result.failure.message).toMatch(/project is unavailable|does not match/);
          expect(ghCalls).toEqual([]);
          expect(
            (yield* runGit(repoDir, ["worktree", "list", "--porcelain"])).stdout.match(
              /^worktree /gm,
            ),
          ).toHaveLength(1);
        }
      }),
  );

  it.effect("status includes PR metadata when branch already has an open PR", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-open-pr"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-open-pr"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 13,
                title: "Existing PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/13",
                baseRefName: "main",
                headRefName: "feature/status-open-pr",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.isRepo).toBe(true);
      expect(status.hasPrimaryRemote).toBe(true);
      expect(status.isDefaultRef).toBe(false);
      expect(status.refName).toBe("feature/status-open-pr");
      expect(status.pr).toEqual({
        number: 13,
        title: "Existing PR",
        url: "https://github.com/pingdotgg/codething-mvp/pull/13",
        baseRef: "main",
        headRef: "feature/status-open-pr",
        state: "open",
      });
    }),
  );

  it.effect("status trims PR metadata returned by gh before publishing it", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-trimmed-pr"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-trimmed-pr"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 14,
                title: "  Existing PR title  \n",
                url: " https://github.com/pingdotgg/codething-mvp/pull/14 ",
                baseRefName: " main ",
                headRefName: "\tfeature/status-trimmed-pr\t",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.pr).toEqual({
        number: 14,
        title: "Existing PR title",
        url: "https://github.com/pingdotgg/codething-mvp/pull/14",
        baseRef: "main",
        headRef: "feature/status-trimmed-pr",
        state: "open",
      });
    }),
  );

  it.effect("status ignores invalid gh pr list entries and keeps valid ones", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-valid-pr-entry"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-valid-pr-entry"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 0,
                title: "invalid",
                url: "https://github.com/pingdotgg/codething-mvp/pull/0",
                baseRefName: "main",
                headRefName: "feature/invalid",
              },
              {
                number: 15,
                title: "  Valid PR title  ",
                url: " https://github.com/pingdotgg/codething-mvp/pull/15 ",
                baseRefName: " main ",
                headRefName: "\tfeature/status-valid-pr-entry\t",
                headRepository: {
                  nameWithOwner: "   ",
                },
                headRepositoryOwner: {
                  login: "   ",
                },
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.pr).toEqual({
        number: 15,
        title: "Valid PR title",
        url: "https://github.com/pingdotgg/codething-mvp/pull/15",
        baseRef: "main",
        headRef: "feature/status-valid-pr-entry",
        state: "open",
      });
    }),
  );

  it.effect("status preserves lowercase merged and closed PR states from gh json", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-lowercase-state"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-lowercase-state"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 16,
                title: "Closed PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/16",
                baseRefName: "main",
                headRefName: "feature/status-lowercase-state",
                state: "closed",
                updatedAt: "2026-01-01T00:00:00.000Z",
              },
              {
                number: 17,
                title: "Merged PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/17",
                baseRefName: "main",
                headRefName: "feature/status-lowercase-state",
                state: "merged",
                updatedAt: "2026-01-02T00:00:00.000Z",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.pr).toEqual({
        number: 17,
        title: "Merged PR",
        url: "https://github.com/pingdotgg/codething-mvp/pull/17",
        baseRef: "main",
        headRef: "feature/status-lowercase-state",
        state: "merged",
      });
    }),
  );

  it.effect("status returns an explicit non-repo result for non-git directories", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTempDir("ryco-git-manager-non-repo-");
      const { manager } = yield* makeManager();

      const status = yield* manager.status({ cwd });

      expect(status).toEqual({
        isRepo: false,
        hasPrimaryRemote: false,
        isDefaultRef: false,
        refName: null,
        hasWorkingTreeChanges: false,
        workingTree: {
          files: [],
          insertions: 0,
          deletions: 0,
        },
        hasUpstream: false,
        aheadCount: 0,
        behindCount: 0,
        aheadOfDefaultCount: 0,
        pr: null,
      });
    }),
  );

  it.effect("status returns an explicit non-repo result for deleted directories", () =>
    Effect.gen(function* () {
      const rootDir = yield* makeTempDir("ryco-git-manager-missing-dir-");
      const cwd = path.join(rootDir, "deleted-repo");
      yield* makeDirectory(cwd);
      yield* removePath(cwd);
      const { manager } = yield* makeManager();

      const status = yield* manager.status({ cwd });

      expect(status).toEqual({
        isRepo: false,
        hasPrimaryRemote: false,
        isDefaultRef: false,
        refName: null,
        hasWorkingTreeChanges: false,
        workingTree: {
          files: [],
          insertions: 0,
          deletions: 0,
        },
        hasUpstream: false,
        aheadCount: 0,
        behindCount: 0,
        aheadOfDefaultCount: 0,
        pr: null,
      });
    }),
  );

  it.effect("status caches repeated lookups until explicit invalidation", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-cache"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-cache"]);

      const existingPr = {
        number: 113,
        title: "Cached PR",
        url: "https://github.com/pingdotgg/codething-mvp/pull/113",
        baseRefName: "main",
        headRefName: "feature/status-cache",
      };
      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: [JSON.stringify([existingPr]), JSON.stringify([existingPr])],
        },
      });

      const first = yield* manager.status({ cwd: repoDir });
      const second = yield* manager.status({ cwd: repoDir });

      expect(first.pr?.number).toBe(113);
      expect(second.pr?.number).toBe(113);
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toHaveLength(1);

      yield* manager.invalidateRemoteStatus(repoDir);
      const refreshed = yield* manager.remoteStatus({ cwd: repoDir });

      expect(refreshed?.pr?.number).toBe(113);
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toHaveLength(2);
      expect(ghCalls).not.toContain("getPullRequestStackSummaries");
    }),
  );

  /** A checkout tracking `feature/tracked` on a bare remote that another clone moved ahead. */
  const makeRemoteAheadFixture = Effect.gen(function* () {
    const repoDir = yield* makeTempDir("ryco-git-manager-");
    yield* initRepo(repoDir);
    yield* runGit(repoDir, ["checkout", "-b", "feature/tracked"]);
    const remoteDir = yield* createBareRemote();
    yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
    yield* runGit(repoDir, ["push", "-u", "origin", "feature/tracked"]);
    const otherDir = yield* makeTempDir("ryco-git-manager-other-");
    yield* runGit(otherDir, ["clone", "--branch", "feature/tracked", remoteDir, "."]);
    yield* configureTestGitCommitIdentity(otherDir, runGit);
    yield* runGit(otherDir, ["commit", "--allow-empty", "-m", "Moved ahead"]);
    yield* runGit(otherDir, ["push", "origin", "feature/tracked"]);
    return { repoDir: fs.realpathSync(repoDir) };
  });
  const commandsOf = (calls: ReadonlyArray<GitVcsDriver.ExecuteGitInput>) =>
    calls.map((call) => call.args.join(" "));
  const isWorkingTreeScan = (command: string) =>
    command.startsWith("status ") || command.includes("diff HEAD");

  it.effect("recomputes only the upstream counts for remote status after a fetch", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* makeRemoteAheadFixture;
      const calls: GitVcsDriver.ExecuteGitInput[] = [];
      const { manager } = yield* makeManager({
        gitExecute: (input, execute) => {
          calls.push(input);
          return execute(input);
        },
      });

      yield* manager.localStatus({ cwd: repoDir });
      calls.length = 0;
      const remote = yield* manager.remoteStatus({ cwd: repoDir }, { fetch: true });

      expect(remote?.behindCount).toBe(1);
      const commands = commandsOf(calls);
      expect(calls.some((call) => call.operation === "GitVcsDriver.fetchRemoteForStatus")).toBe(
        true,
      );
      expect(commands).toContain("rev-list --left-right --count @{upstream}...HEAD");
      expect(commands.filter(isWorkingTreeScan)).toEqual([]);
    }),
  );

  it.effect("names the upstream and the commit its counts were read at", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* makeRemoteAheadFixture;
      const head = (yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
      const { manager } = yield* makeManager();

      const remote = yield* manager.remoteStatus({ cwd: repoDir }, { fetch: true });
      expect(remote).toMatchObject({
        hasUpstream: true,
        upstreamRef: "origin/feature/tracked",
        headCommit: head,
        aheadCount: 0,
        behindCount: 1,
      });
      expect(yield* manager.status({ cwd: repoDir })).toMatchObject({
        upstreamRef: "origin/feature/tracked",
        headCommit: head,
      });

      yield* runGit(repoDir, ["checkout", "-b", "feature/unpublished"]);
      yield* manager.invalidateStatus(repoDir);
      expect(yield* manager.remoteStatus({ cwd: repoDir })).toMatchObject({
        hasUpstream: false,
        upstreamRef: null,
      });
    }),
  );

  it.effect("reuses local status details when the status fetch fails", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* makeRemoteAheadFixture;
      yield* runGit(repoDir, ["remote", "set-url", "origin", path.join(repoDir, "missing")]);
      const calls: GitVcsDriver.ExecuteGitInput[] = [];
      const { manager } = yield* makeManager({
        gitExecute: (input, execute) => {
          calls.push(input);
          return execute(input);
        },
      });

      yield* manager.localStatus({ cwd: repoDir });
      calls.length = 0;
      const remote = yield* manager.remoteStatus({ cwd: repoDir }, { fetch: true });

      // The fetch ran and failed: the tracking refs did not move.
      expect(remote?.behindCount).toBe(0);
      const commands = commandsOf(calls);
      expect(calls.some((call) => call.operation === "GitVcsDriver.fetchRemoteForStatus")).toBe(
        true,
      );
      expect(commands.filter((command) => command.startsWith("rev-list --left-right"))).toEqual([]);
      expect(commands.filter(isWorkingTreeScan)).toEqual([]);
    }),
  );

  it.effect("does not reuse a local status read that a fetch overtook", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* makeRemoteAheadFixture;
      const firstStatusDone = yield* Deferred.make<void>();
      const releaseFirstStatus = yield* Deferred.make<void>();
      let statusReads = 0;
      const { manager } = yield* makeManager({
        gitExecute: (input, execute) =>
          input.args[0] === "status" && ++statusReads === 1
            ? // Read before the fetch, but finish after it.
              execute(input).pipe(
                Effect.tap(() => Deferred.succeed(firstStatusDone, undefined)),
                Effect.tap(() => Deferred.await(releaseFirstStatus)),
              )
            : execute(input),
      });

      const localRead = yield* manager.localStatus({ cwd: repoDir }).pipe(Effect.forkScoped);
      yield* Deferred.await(firstStatusDone);
      const fetched = yield* manager.remoteStatus({ cwd: repoDir }, { fetch: true });
      expect(fetched?.behindCount).toBe(1);
      yield* Deferred.succeed(releaseFirstStatus, undefined);
      yield* Fiber.join(localRead);

      // The remote half is recomputed without a fetch of its own.
      yield* manager.invalidateRemoteStatus(repoDir);
      const remote = yield* manager.remoteStatus({ cwd: repoDir });
      expect(remote?.behindCount).toBe(1);
    }),
  );

  it.effect("skips pull request lookups for a provably unpublished branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/local-only"]);

      const { manager, ghCalls } = yield* makeManager();
      const status = yield* manager.status({ cwd: repoDir });

      expect(status.refName).toBe("feature/local-only");
      expect(status.pr).toBeNull();
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toHaveLength(0);
    }),
  );

  it.effect("queries pull requests for a pushed branch without configured upstream", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pushed-no-upstream"]);
      yield* runGit(repoDir, ["push", "origin", "feature/pushed-no-upstream"]);

      const { manager, ghCalls } = yield* makeManager();
      yield* manager.status({ cwd: repoDir });

      expect(ghCalls.filter((call) => call.startsWith("pr list ")).length).toBeGreaterThan(0);
    }),
  );

  it.effect("propagates pull request provider failures to remote status polling", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/provider-failure"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/provider-failure"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          failWith: new GitHubCliError({ operation: "execute", detail: "provider unavailable" }),
        },
      });

      const error = yield* manager.remoteStatus({ cwd: repoDir }).pipe(Effect.flip);
      expect(String(error)).toContain("provider unavailable");
    }),
  );

  it.effect("reports no pull request for a repository without a hosting provider", () =>
    Effect.gen(function* () {
      // A freshly initialized repository (e.g. a promoted chat) has no remote yet.
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);

      const { manager, ghCalls } = yield* makeManager({ detectSourceControlFromRemotes: true });
      const remote = yield* manager.remoteStatus({ cwd: repoDir });

      expect(remote).toMatchObject({ hasUpstream: false, pr: null });
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toHaveLength(0);
    }),
  );

  const indexedPullRequest = (input: {
    number: number;
    headRefName: string;
    state: "OPEN" | "MERGED" | "CLOSED";
  }) => ({
    number: input.number,
    title: `PR ${input.number}`,
    url: `https://github.com/acme/app/pull/${input.number}`,
    baseRefName: "main",
    headRefName: input.headRefName,
    state: input.state,
    updatedAt: `2026-03-${String(10 + (input.number % 10)).padStart(2, "0")}T07:00:00Z`,
    isCrossRepository: false,
  });

  it.effect(
    "an explicit picker refresh replaces both the cached list and its repository index",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(cwd);
        yield* runGit(cwd, ["remote", "add", "origin", "https://github.com/acme/app.git"]);
        const { manager, ghCalls } = yield* makeManager({
          detectSourceControlFromRemotes: true,
          ghScenario: {
            prListSequence: [1, 2].map((number) =>
              JSON.stringify([
                indexedPullRequest({ number, headRefName: "feature", state: "OPEN" }),
              ]),
            ),
          },
        });
        const read = (fresh = false) =>
          manager.cachedRepositoryList({
            cwd,
            key: "picker",
            fresh,
            load: manager.indexedChangeRequests({ cwd, scope: "open", fresh }),
          });
        expect((yield* read())?.[0]?.number).toBe(1);
        expect((yield* read(true))?.[0]?.number).toBe(2);
        expect((yield* read())?.[0]?.number).toBe(2);
        const index = yield* manager.indexedChangeRequests({ cwd, scope: "open" });
        expect(index?.[0]?.number).toBe(2);
        expect(ghCalls.filter((call) => call.startsWith("pr list "))).toHaveLength(2);
      }),
  );

  it.effect("answers every checkout of a repository from one lean change request listing", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/indexed"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/indexed"]);
      const worktreeDir = path.join(yield* makeTempDir("ryco-git-manager-wt-"), "second");
      yield* runGit(repoDir, ["worktree", "add", "-b", "feature/second", worktreeDir, "main"]);
      yield* runGit(worktreeDir, ["push", "-u", "origin", "feature/second"]);
      yield* runGit(repoDir, ["remote", "set-url", "origin", "https://github.com/acme/app.git"]);

      const { manager, ghCalls } = yield* makeManager({
        detectSourceControlFromRemotes: true,
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              indexedPullRequest({ number: 12, headRefName: "feature/indexed", state: "OPEN" }),
              indexedPullRequest({ number: 11, headRefName: "feature/second", state: "MERGED" }),
            ]),
          ],
        },
      });

      const first = yield* manager.remoteStatus({ cwd: repoDir });
      const second = yield* manager.remoteStatus({ cwd: worktreeDir });

      expect(first?.pr).toMatchObject({ number: 12, state: "open" });
      expect(second?.pr).toMatchObject({ number: 11, state: "merged" });
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toEqual([
        `pr list --state all --limit 100 --json ${formatGitHubJsonFields(GITHUB_PULL_REQUEST_SUMMARY_LIST_JSON_FIELDS)}`,
      ]);
    }),
  );

  it.effect("asks per branch only when the listings cannot rule out an older change request", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/old"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/old"]);
      yield* runGit(repoDir, ["remote", "set-url", "origin", "https://github.com/acme/app.git"]);

      // A full window of unrelated recent change requests, and no open ones.
      const recent = Array.from({ length: 100 }, (_, index) =>
        indexedPullRequest({ number: 200 + index, headRefName: `other/${index}`, state: "MERGED" }),
      );
      const { manager, ghCalls } = yield* makeManager({
        detectSourceControlFromRemotes: true,
        ghScenario: {
          prListSequence: [JSON.stringify(recent), JSON.stringify([])],
          prListByHeadSelector: {
            "feature/old": JSON.stringify([
              indexedPullRequest({ number: 3, headRefName: "feature/old", state: "MERGED" }),
            ]),
          },
        },
      });

      const featureStatus = yield* manager.remoteStatus({ cwd: repoDir });
      expect(featureStatus?.pr).toMatchObject({ number: 3, state: "merged" });
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toEqual([
        `pr list --state all --limit 100 --json ${formatGitHubJsonFields(GITHUB_PULL_REQUEST_SUMMARY_LIST_JSON_FIELDS)}`,
        `pr list --state open --limit 100 --json ${formatGitHubJsonFields(GITHUB_PULL_REQUEST_SUMMARY_LIST_JSON_FIELDS)}`,
        `pr list --head feature/old --state all --limit 20 --json ${formatGitHubJsonFields(GITHUB_PULL_REQUEST_SUMMARY_LIST_JSON_FIELDS)}`,
      ]);

      // On the default branch only open change requests count, and the open
      // listing is complete: no per-branch question.
      yield* runGit(repoDir, ["checkout", "main"]);
      yield* manager.invalidateLocalStatus(repoDir);
      const callsBefore = ghCalls.length;
      const mainStatus = yield* manager.refSummary(repoDir);
      expect(mainStatus).toMatchObject({ refName: "main", isDefaultRef: true, pr: null });
      expect(ghCalls.slice(callsBefore).filter((call) => call.includes("--head"))).toEqual([]);
    }),
  );

  it.effect("caches per-branch answers per repository until the index is invalidated", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/old"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/old"]);
      yield* runGit(repoDir, ["remote", "set-url", "origin", "https://github.com/acme/app.git"]);

      const recent = Array.from({ length: 100 }, (_, index) =>
        indexedPullRequest({ number: 200 + index, headRefName: `other/${index}`, state: "MERGED" }),
      );
      const { manager, ghCalls } = yield* makeManager({
        detectSourceControlFromRemotes: true,
        ghScenario: {
          prListSequence: [
            JSON.stringify(recent),
            JSON.stringify([]),
            JSON.stringify(recent),
            JSON.stringify([]),
          ],
          prListByHeadSelector: {
            "feature/old": JSON.stringify([
              indexedPullRequest({ number: 3, headRefName: "feature/old", state: "MERGED" }),
            ]),
          },
        },
      });
      const headCalls = () => ghCalls.filter((call) => call.includes("pr list --head "));

      // The full status and the sidebar summary keep separate result caches,
      // but share the repository's index and its per-branch answers.
      expect((yield* manager.remoteStatus({ cwd: repoDir }))?.pr).toMatchObject({ number: 3 });
      expect((yield* manager.refSummary(repoDir)).pr).toMatchObject({ number: 3 });
      expect(headCalls()).toHaveLength(1);

      // An explicit refresh drops the branch answers along with the index.
      yield* manager.invalidateRemoteStatus(repoDir);
      expect((yield* manager.remoteStatus({ cwd: repoDir }))?.pr).toMatchObject({ number: 3 });
      expect(headCalls()).toHaveLength(2);
    }),
  );

  it.effect("does not fall back to per-branch queries when the index listing fails", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/offline"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/offline"]);
      yield* runGit(repoDir, ["remote", "set-url", "origin", "https://github.com/acme/app.git"]);

      const { manager, ghCalls } = yield* makeManager({
        detectSourceControlFromRemotes: true,
        ghScenario: {
          failRepositoryListWith: new GitHubCliError({
            operation: "execute",
            detail: "host unreachable",
          }),
        },
      });

      const error = yield* manager.remoteStatus({ cwd: repoDir }).pipe(Effect.flip);
      expect(String(error)).toContain("host unreachable");
      const summary = yield* manager.refSummary(repoDir);
      expect(summary).toMatchObject({ refName: "feature/offline", pr: null });
      expect(ghCalls.filter((call) => call.includes("pr list --head "))).toEqual([]);
      // The failed listing is remembered briefly instead of retried per read.
      expect(ghCalls.filter((call) => call.startsWith("pr list --state all "))).toHaveLength(1);
    }),
  );

  it.effect("asks a rate-limited forge once per pause and keeps badges on the last listing", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/indexed"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/indexed"]);
      const worktreeDir = path.join(yield* makeTempDir("ryco-git-manager-wt-"), "second");
      yield* runGit(repoDir, ["worktree", "add", "-b", "feature/second", worktreeDir, "main"]);
      yield* runGit(worktreeDir, ["push", "-u", "origin", "feature/second"]);
      yield* runGit(repoDir, ["remote", "set-url", "origin", "https://github.com/acme/app.git"]);

      const listing = JSON.stringify([
        indexedPullRequest({ number: 12, headRefName: "feature/indexed", state: "OPEN" }),
        indexedPullRequest({ number: 11, headRefName: "feature/second", state: "MERGED" }),
      ]);
      const pauseEnd = 5 * 60_000;
      let rateLimited: GitHubCliError | undefined;
      const { manager, ghCalls } = yield* makeManager({
        detectSourceControlFromRemotes: true,
        guardForgeRateLimits: true,
        ghScenario: {
          prListSequence: [listing, listing],
          failRepositoryListWith: () => rateLimited,
        },
      });
      const listCalls = () =>
        ghCalls.filter((call) => call.startsWith("pr list --state all ")).length;
      /** One tick of a checkout's remote-status poll: invalidate, then read. */
      const poll = (cwd: string) =>
        manager
          .invalidateRemoteStatus(cwd)
          .pipe(Effect.andThen(manager.remoteStatus({ cwd })), Effect.flip);

      expect((yield* manager.remoteStatus({ cwd: repoDir }))?.pr).toMatchObject({ number: 12 });
      expect(listCalls()).toBe(1);

      // GitHub starts rate limiting until five minutes from now.
      rateLimited = new GitHubCliError({
        operation: "execute",
        detail: "GitHub API rate limit exceeded. Wait for the reset window and retry.",
        failureKind: "rate-limited",
        retryAt: pauseEnd,
      });
      expect(yield* poll(repoDir)).toMatchObject({ reason: "rate-limited", retryAt: pauseEnd });
      expect(listCalls()).toBe(2);

      // Every poll of every checkout of the repository invalidates first; while
      // the pause runs they share the held answer instead of asking again.
      for (let tick = 0; tick < 9; tick += 1) {
        yield* TestClock.adjust("30 seconds");
        expect(yield* poll(repoDir)).toMatchObject({ reason: "rate-limited" });
        expect(yield* poll(worktreeDir)).toMatchObject({ reason: "rate-limited" });
      }
      expect(listCalls()).toBe(2);

      // Background badges keep the last listing, flagged so it creates no links.
      const badge = yield* inBackgroundProcessLane(manager.refSummary(worktreeDir));
      expect(badge).toMatchObject({ pr: { number: 11 }, prServedWhilePaused: true });
      const rows = yield* inBackgroundProcessLane(
        manager.indexedChangeRequests({ cwd: repoDir, scope: "all" }),
      );
      expect(rows?.map((row) => row.number)).toEqual([12, 11]);
      expect(pausedUntilOf(rows)).toBe(pauseEnd);
      expect((yield* manager.indexedPullRequestStates(repoDir)).size).toBe(0);
      expect(listCalls()).toBe(2);

      // The pause is over: the next poll asks again.
      rateLimited = undefined;
      yield* TestClock.adjust("31 seconds");
      yield* manager.invalidateRemoteStatus(repoDir);
      expect((yield* manager.remoteStatus({ cwd: repoDir }))?.pr).toMatchObject({ number: 12 });
      expect(listCalls()).toBe(3);
      expect(yield* manager.refSummary(repoDir)).not.toHaveProperty("prServedWhilePaused");
    }).pipe(Effect.provideService(ForgeRateLimits, new ForgeRateLimitStore())),
  );

  it.effect("summarizes a checkout's badge from HEAD, config and the index", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/badge"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/badge"]);
      yield* runGit(repoDir, ["remote", "set-url", "origin", "git@github.com:acme/app.git"]);

      const { manager, ghCalls } = yield* makeManager({
        detectSourceControlFromRemotes: true,
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              indexedPullRequest({ number: 21, headRefName: "feature/badge", state: "OPEN" }),
            ]),
          ],
        },
      });

      const summary = yield* manager.refSummary(repoDir);
      expect(summary).toMatchObject({
        isRepo: true,
        refName: "feature/badge",
        isDefaultRef: false,
        hasPrimaryRemote: true,
        hasUpstream: true,
        sourceControlProvider: { kind: "github" },
        pr: { number: 21, headRef: "feature/badge", state: "open" },
      });
      // Repeated reads (sidebar rows scrolling back into view) are cached.
      yield* manager.refSummary(repoDir);
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toHaveLength(1);

      // A checkout switch is read from disk and misses the cache at once.
      yield* runGit(repoDir, ["checkout", "-b", "feature/next"]);
      expect((yield* manager.refSummary(repoDir)).refName).toBe("feature/next");
    }),
  );

  it.effect("does not ask the forge about a branch that was never published", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["remote", "add", "origin", "git@github.com:acme/app.git"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/local-only"]);

      const { manager, ghCalls } = yield* makeManager({
        detectSourceControlFromRemotes: true,
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              indexedPullRequest({ number: 31, headRefName: "feature/local-only", state: "OPEN" }),
            ]),
          ],
        },
      });

      // Someone else's change request may share the name; this branch has none.
      const summary = yield* manager.refSummary(repoDir);
      expect(summary).toMatchObject({
        refName: "feature/local-only",
        hasUpstream: false,
        pr: null,
      });
      expect(ghCalls.filter((call) => call.startsWith("pr "))).toEqual([]);
    }),
  );

  it.effect("still propagates provider failures for a repository on a recognized host", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/hosted-failure"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/hosted-failure"]);
      yield* runGit(repoDir, ["remote", "set-url", "origin", "https://github.com/acme/app.git"]);

      const { manager } = yield* makeManager({
        detectSourceControlFromRemotes: true,
        ghScenario: {
          failWith: new GitHubCliError({ operation: "execute", detail: "provider unavailable" }),
        },
      });

      const error = yield* manager.remoteStatus({ cwd: repoDir }).pipe(Effect.flip);
      expect(String(error)).toContain("provider unavailable");
    }),
  );

  it.effect(
    "status ignores unrelated fork PRs when the current branch tracks the same repository",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);

        const { manager } = yield* makeManager({
          ghScenario: {
            prListSequence: [
              JSON.stringify([
                {
                  number: 1661,
                  title: "Fork PR from main",
                  url: "https://github.com/pingdotgg/ryco/pull/1661",
                  baseRefName: "main",
                  headRefName: "main",
                  state: "OPEN",
                  updatedAt: "2026-04-01T15:00:00Z",
                  isCrossRepository: true,
                  headRepository: {
                    nameWithOwner: "lnieuwenhuis/ryco",
                  },
                  headRepositoryOwner: {
                    login: "lnieuwenhuis",
                  },
                },
              ]),
            ],
          },
        });

        const status = yield* manager.status({ cwd: repoDir });
        expect(status.refName).toBe("main");
        expect(status.pr).toBeNull();
      }),
  );

  it.effect(
    "status detects cross-repo PRs from the upstream remote URL owner",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
        yield* runGit(repoDir, ["checkout", "-b", "statemachine"]);
        fs.writeFileSync(path.join(repoDir, "fork-pr.txt"), "fork pr\n");
        yield* runGit(repoDir, ["add", "fork-pr.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Fork PR branch"]);
        yield* runGit(repoDir, ["push", "-u", "fork-seed", "statemachine"]);
        yield* runGit(repoDir, ["checkout", "-b", "ryco/pr-488/statemachine"]);
        yield* runGit(repoDir, ["branch", "--set-upstream-to", "fork-seed/statemachine"]);
        yield* runGit(repoDir, [
          "config",
          "remote.fork-seed.url",
          "git@github.com:jasonLaster/codething-mvp.git",
        ]);

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            prListSequence: [
              JSON.stringify([]),
              JSON.stringify([]),
              JSON.stringify([
                {
                  number: 488,
                  title: "Rebase this PR on latest main",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/488",
                  baseRefName: "main",
                  headRefName: "statemachine",
                  state: "OPEN",
                  updatedAt: "2026-03-10T07:00:00Z",
                  isCrossRepository: true,
                  headRepository: {
                    nameWithOwner: "jasonLaster/codething-mvp",
                  },
                  headRepositoryOwner: {
                    login: "jasonLaster",
                  },
                },
              ]),
            ],
          },
        });

        const status = yield* manager.status({ cwd: repoDir });
        expect(status.refName).toBe("ryco/pr-488/statemachine");
        expect(status.pr).toEqual({
          number: 488,
          title: "Rebase this PR on latest main",
          url: "https://github.com/pingdotgg/codething-mvp/pull/488",
          baseRef: "main",
          headRef: "statemachine",
          state: "open",
        });
        expect(ghCalls).toContain(
          `pr list --head jasonLaster:statemachine --state all --limit 20 --json ${formatGitHubJsonFields(GITHUB_PULL_REQUEST_SUMMARY_LIST_JSON_FIELDS)}`,
        );
      }),
    20_000,
  );

  it.effect(
    "status ignores synthetic local branch aliases when the upstream remote name contains slashes",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const upstreamDir = yield* createBareRemote();
        yield* configureRemote(repoDir, "origin", originDir, "origin");
        yield* configureRemote(repoDir, "my-org/upstream", upstreamDir, "my-org/upstream");

        yield* runGit(repoDir, ["checkout", "-b", "effect-atom"]);
        yield* runGit(repoDir, ["push", "-u", "origin", "effect-atom"]);
        yield* runGit(repoDir, ["push", "-u", "my-org/upstream", "effect-atom"]);
        yield* runGit(repoDir, [
          "config",
          "remote.origin.url",
          "git@github.com:pingdotgg/codething-mvp.git",
        ]);
        yield* runGit(repoDir, ["config", "remote.origin.pushurl", originDir]);
        yield* runGit(repoDir, [
          "config",
          "remote.my-org/upstream.url",
          "git@github.com:pingdotgg/codething-mvp.git",
        ]);
        yield* runGit(repoDir, ["config", "remote.my-org/upstream.pushurl", upstreamDir]);
        yield* runGit(repoDir, ["checkout", "main"]);
        yield* runGit(repoDir, ["branch", "-D", "effect-atom"]);
        yield* runGit(repoDir, ["checkout", "--track", "my-org/upstream/effect-atom"]);

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            prListByHeadSelector: {
              "effect-atom": JSON.stringify([
                {
                  number: 1618,
                  title: "Correct PR",
                  url: "https://github.com/pingdotgg/ryco/pull/1618",
                  baseRefName: "main",
                  headRefName: "effect-atom",
                  state: "OPEN",
                  updatedAt: "2026-03-01T10:00:00Z",
                },
              ]),
              "upstream/effect-atom": JSON.stringify([
                {
                  number: 1518,
                  title: "Wrong PR",
                  url: "https://github.com/pingdotgg/ryco/pull/1518",
                  baseRefName: "main",
                  headRefName: "upstream/effect-atom",
                  state: "OPEN",
                  updatedAt: "2026-04-01T10:00:00Z",
                },
              ]),
              "pingdotgg:effect-atom": JSON.stringify([]),
              "my-org/upstream:effect-atom": JSON.stringify([]),
              "pingdotgg:upstream/effect-atom": JSON.stringify([
                {
                  number: 1518,
                  title: "Wrong PR",
                  url: "https://github.com/pingdotgg/ryco/pull/1518",
                  baseRefName: "main",
                  headRefName: "upstream/effect-atom",
                  state: "OPEN",
                  updatedAt: "2026-04-01T10:00:00Z",
                },
              ]),
              "my-org/upstream:upstream/effect-atom": JSON.stringify([
                {
                  number: 1518,
                  title: "Wrong PR",
                  url: "https://github.com/pingdotgg/ryco/pull/1518",
                  baseRefName: "main",
                  headRefName: "upstream/effect-atom",
                  state: "OPEN",
                  updatedAt: "2026-04-01T10:00:00Z",
                },
              ]),
            },
          },
        });

        const status = yield* manager.status({ cwd: repoDir });
        expect(status.refName).toBe("upstream/effect-atom");
        expect(status.pr).toEqual({
          number: 1618,
          title: "Correct PR",
          url: "https://github.com/pingdotgg/ryco/pull/1618",
          baseRef: "main",
          headRef: "effect-atom",
          state: "open",
        });
        expect(ghCalls.some((call) => call.includes("pr list --head upstream/effect-atom "))).toBe(
          false,
        );
        expect(
          ghCalls.some((call) => call.includes("pr list --head pingdotgg:upstream/effect-atom ")),
        ).toBe(false);
        expect(
          ghCalls.some((call) =>
            call.includes("pr list --head my-org/upstream:upstream/effect-atom "),
          ),
        ).toBe(false);
      }),
    20_000,
  );

  it.effect("status returns merged PR state when latest PR was merged", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-merged-pr"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 22,
                title: "Merged PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/22",
                baseRefName: "main",
                headRefName: "feature/status-merged-pr",
                state: "MERGED",
                mergedAt: "2026-01-30T10:00:00Z",
                updatedAt: "2026-01-30T10:00:00Z",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.refName).toBe("feature/status-merged-pr");
      expect(status.pr).toEqual({
        number: 22,
        title: "Merged PR",
        url: "https://github.com/pingdotgg/codething-mvp/pull/22",
        baseRef: "main",
        headRef: "feature/status-merged-pr",
        state: "merged",
      });
    }),
  );

  it.effect("status hides merged PRs on the default branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 23,
                title: "Merged PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/23",
                baseRefName: "feature/status-default-branch-target",
                headRefName: "main",
                state: "MERGED",
                mergedAt: "2026-01-30T10:00:00Z",
                updatedAt: "2026-01-30T10:00:00Z",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.refName).toBe("main");
      expect(status.pr).toBeNull();
    }),
  );

  it.effect("status prefers open PR when merged PR has newer updatedAt", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-open-over-merged"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 45,
                title: "Merged PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/45",
                baseRefName: "main",
                headRefName: "feature/status-open-over-merged",
                state: "MERGED",
                mergedAt: "2026-01-31T10:00:00Z",
                updatedAt: "2026-02-01T10:00:00Z",
              },
              {
                number: 46,
                title: "Open PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/46",
                baseRefName: "main",
                headRefName: "feature/status-open-over-merged",
                state: "OPEN",
                updatedAt: "2026-01-30T10:00:00Z",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.refName).toBe("feature/status-open-over-merged");
      expect(status.pr).toEqual({
        number: 46,
        title: "Open PR",
        url: "https://github.com/pingdotgg/codething-mvp/pull/46",
        baseRef: "main",
        headRef: "feature/status-open-over-merged",
        state: "open",
      });
    }),
  );

  it.effect("status surfaces pull request lookup failures", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-no-gh"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-no-gh"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          failWith: new GitHubCliError({
            operation: "execute",
            detail: "GitHub CLI (`gh`) is required but not available on PATH.",
          }),
        },
      });

      const error = yield* manager.status({ cwd: repoDir }).pipe(Effect.flip);
      expect(String(error)).toContain("required but not available on PATH");
    }),
  );

  it.effect("creates a commit when working tree is dirty", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      fs.writeFileSync(path.join(repoDir, "README.md"), "hello\nworld\n");

      const { manager } = yield* makeManager();
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit",
      });

      expect(result.branch.status).toBe("skipped_not_requested");
      expect(result.commit.status).toBe("created");
      expect(result.push.status).toBe("skipped_not_requested");
      expect(result.pr.status).toBe("skipped_not_requested");
      expect(result.toast).toMatchObject({
        description: "Implement stacked git actions",
        cta: {
          kind: "run_action",
          label: "Push",
          action: {
            kind: "push",
          },
        },
      });
      expect(result.toast.title).toMatch(/^Committed [0-9a-f]{7}$/);
      expect(
        yield* runGit(repoDir, ["log", "-1", "--pretty=%s"]).pipe(
          Effect.map((result) => result.stdout.trim()),
        ),
      ).toBe("Implement stacked git actions");
    }),
  );

  it.effect("uses custom commit message when provided", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      fs.writeFileSync(path.join(repoDir, "README.md"), "hello\ncustom\n");
      let generatedCount = 0;

      const { manager } = yield* makeManager({
        textGeneration: {
          generateCommitMessage: (input) =>
            Effect.sync(() => {
              generatedCount += 1;
              return {
                subject: "this should not be used",
                body: "",
                ...(input.includeBranch ? { branch: "feature/unused" } : {}),
              };
            }),
        },
      });
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit",
        commitMessage: "feat: custom summary line\n\n- details from user",
      });

      expect(result.branch.status).toBe("skipped_not_requested");
      expect(result.commit.status).toBe("created");
      expect(result.commit.subject).toBe("feat: custom summary line");
      expect(generatedCount).toBe(0);
      expect(
        yield* runGit(repoDir, ["log", "-1", "--pretty=%s"]).pipe(
          Effect.map((result) => result.stdout.trim()),
        ),
      ).toBe("feat: custom summary line");
      expect(
        yield* runGit(repoDir, ["log", "-1", "--pretty=%b"]).pipe(
          Effect.map((result) => result.stdout.trim()),
        ),
      ).toContain("- details from user");
    }),
  );

  it.effect("commits only selected files when filePaths is provided", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      fs.writeFileSync(path.join(repoDir, "a.txt"), "file a\n");
      fs.writeFileSync(path.join(repoDir, "b.txt"), "file b\n");

      const { manager } = yield* makeManager();
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit",
        filePaths: ["a.txt"],
      });

      expect(result.commit.status).toBe("created");

      // b.txt should remain in the working tree
      const statusStdout = yield* runGit(repoDir, ["status", "--porcelain"]).pipe(
        Effect.map((r) => r.stdout),
      );
      expect(statusStdout).toContain("b.txt");
      expect(statusStdout).not.toContain("a.txt");
    }),
  );

  describe("staged-only commits", () => {
    const LINES = Array.from({ length: 30 }, (_, index) => `line ${index}\n`).join("");
    /** `notes.txt` with its first hunk staged and a second, later hunk only in the working file. */
    const stagePartialEdit = (repoDir: string) =>
      Effect.gen(function* () {
        fs.writeFileSync(path.join(repoDir, "notes.txt"), LINES);
        yield* runGit(repoDir, ["add", "notes.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Add notes"]);
        const staged = LINES.replace("line 2\n", "staged edit\n");
        fs.writeFileSync(path.join(repoDir, "notes.txt"), staged);
        yield* runGit(repoDir, ["add", "notes.txt"]);
        fs.writeFileSync(
          path.join(repoDir, "notes.txt"),
          staged.replace("line 25\n", "unstaged edit\n"),
        );
      });
    const headSha = (repoDir: string) =>
      runGit(repoDir, ["rev-parse", "HEAD"]).pipe(Effect.map((result) => result.stdout.trim()));

    it.effect("commits exactly the reviewed index and keeps every unstaged change", () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        yield* stagePartialEdit(repoDir);
        fs.writeFileSync(path.join(repoDir, "README.md"), "hello\nunstaged readme\n");
        fs.writeFileSync(path.join(repoDir, "scratch.txt"), "untracked\n");
        const expectedRevision = yield* readStagedRevision(repoDir);
        // Agent edits to working files after the review do not move what gets committed.
        fs.writeFileSync(path.join(repoDir, "README.md"), "hello\nlater agent edit\n");
        const summaries: string[] = [];

        const { manager } = yield* makeManager({
          textGeneration: {
            generateCommitMessage: (input) =>
              Effect.sync(() => {
                summaries.push(input.stagedSummary);
                return { subject: "Commit the staged notes edit", body: "" };
              }),
          },
        });
        const result = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit",
          stagedOnly: { expectedRevision },
        });

        expect(result.commit.status).toBe("created");
        expect(summaries).toEqual(["M\tnotes.txt"]);
        const committed = (yield* runGit(repoDir, ["show", "HEAD:notes.txt"])).stdout;
        expect(committed).toContain("staged edit");
        expect(committed).not.toContain("unstaged edit");
        expect((yield* runGit(repoDir, ["diff", "--cached", "--name-only"])).stdout).toBe("");
        expect((yield* runGit(repoDir, ["diff"])).stdout).toContain("+unstaged edit");
        expect(fs.readFileSync(path.join(repoDir, "notes.txt"), "utf8")).toContain("unstaged edit");
        const status = (yield* runGit(repoDir, ["status", "--porcelain"])).stdout;
        expect(status).toContain(" M README.md");
        expect(status).toContain("?? scratch.txt");
      }),
    );

    it.effect("describes a staged submodule pointer the user's config would hide", () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const pointer = yield* headSha(repoDir);
        yield* runGit(repoDir, ["config", "diff.ignoreSubmodules", "all"]);
        fs.mkdirSync(path.join(repoDir, "lib"));
        yield* runGit(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${pointer},lib`]);
        fs.writeFileSync(path.join(repoDir, "a.txt"), "reviewed\n");
        yield* runGit(repoDir, ["add", "a.txt"]);
        const expectedRevision = yield* readStagedRevision(repoDir);
        const contexts: { summary: string; patch: string }[] = [];

        const { manager } = yield* makeManager({
          textGeneration: {
            generateCommitMessage: (input) =>
              Effect.sync(() => {
                contexts.push({ summary: input.stagedSummary, patch: input.stagedPatch });
                return { subject: "Commit the file and the submodule pointer", body: "" };
              }),
          },
        });
        const result = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit",
          stagedOnly: { expectedRevision },
        });

        expect(result.commit.status).toBe("created");
        expect(contexts).toHaveLength(1);
        expect(contexts[0]!.summary).toBe("A\ta.txt\nA\tlib");
        expect(contexts[0]!.patch).toContain(`+Subproject commit ${pointer}`);
        expect((yield* runGit(repoDir, ["ls-tree", "HEAD", "lib"])).stdout).toContain(
          `160000 commit ${pointer}\tlib`,
        );
      }),
    );

    it.effect("creates the feature branch and pushes only the staged index", () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* stagePartialEdit(repoDir);
        const expectedRevision = yield* readStagedRevision(repoDir);

        const { manager } = yield* makeManager();
        const result = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit_push",
          featureBranch: true,
          stagedOnly: { expectedRevision },
        });

        expect(result.branch).toEqual({
          status: "created",
          name: "feature/implement-stacked-git-actions",
        });
        expect(result.push.status).toBe("pushed");
        const pushed = (yield* runGit(remoteDir, [
          "show",
          "feature/implement-stacked-git-actions:notes.txt",
        ])).stdout;
        expect(pushed).toContain("staged edit");
        expect(pushed).not.toContain("unstaged edit");
        expect((yield* runGit(repoDir, ["diff"])).stdout).toContain("+unstaged edit");
      }),
    );

    it.effect("refuses an empty index instead of committing working changes", () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        fs.writeFileSync(path.join(repoDir, "README.md"), "hello\nunstaged\n");
        const expectedRevision = yield* readStagedRevision(repoDir);
        const before = yield* headSha(repoDir);

        const { manager } = yield* makeManager();
        const error = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit",
          stagedOnly: { expectedRevision },
        }).pipe(Effect.flip);

        expect(error.message).toContain("Nothing is staged");
        expect(yield* headSha(repoDir)).toBe(before);
        expect((yield* runGit(repoDir, ["status", "--porcelain"])).stdout).toContain(
          " M README.md",
        );
      }),
    );

    it.effect("refuses an index with unmerged entries", () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        yield* runGit(repoDir, ["checkout", "-b", "other"]);
        fs.writeFileSync(path.join(repoDir, "README.md"), "other\n");
        yield* runGit(repoDir, ["commit", "-am", "Other edit"]);
        yield* runGit(repoDir, ["checkout", "main"]);
        fs.writeFileSync(path.join(repoDir, "README.md"), "main\n");
        yield* runGit(repoDir, ["commit", "-am", "Main edit"]);
        const expectedRevision = yield* readStagedRevision(repoDir);
        yield* runGit(repoDir, ["merge", "other"], true);
        const before = yield* headSha(repoDir);

        const { manager } = yield* makeManager();
        const error = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit",
          stagedOnly: { expectedRevision },
        }).pipe(Effect.flip);

        expect(error.message).toContain("Resolve merge conflicts");
        expect(yield* headSha(repoDir)).toBe(before);
        expect((yield* runGit(repoDir, ["ls-files", "--unmerged"])).stdout).not.toBe("");
      }),
    );

    it.effect("refuses an index, HEAD or branch that moved since the review", () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        fs.writeFileSync(path.join(repoDir, "a.txt"), "reviewed\n");
        yield* runGit(repoDir, ["add", "a.txt"]);
        const { manager } = yield* makeManager();
        const expectRefused = (expectedRevision: string) =>
          Effect.gen(function* () {
            const before = yield* headSha(repoDir);
            const error = yield* runStackedAction(manager, {
              cwd: repoDir,
              action: "commit",
              stagedOnly: { expectedRevision },
            }).pipe(Effect.flip);
            expect(error).toBeInstanceOf(GitStagedIndexChangedError);
            expect(yield* headSha(repoDir)).toBe(before);
          });

        let expectedRevision = yield* readStagedRevision(repoDir);
        // An agent stages more after the user reviewed the index.
        fs.writeFileSync(path.join(repoDir, "b.txt"), "agent\n");
        yield* runGit(repoDir, ["add", "b.txt"]);
        yield* expectRefused(expectedRevision);
        expect((yield* runGit(repoDir, ["diff", "--cached", "--name-only"])).stdout).toBe(
          "a.txt\nb.txt\n",
        );

        expectedRevision = yield* readStagedRevision(repoDir);
        yield* runGit(repoDir, ["commit", "--allow-empty", "-m", "HEAD moved"]);
        yield* expectRefused(expectedRevision);

        expectedRevision = yield* readStagedRevision(repoDir);
        yield* runGit(repoDir, ["checkout", "-b", "elsewhere"]);
        yield* expectRefused(expectedRevision);
      }),
    );

    it.effect("refuses changes staged while the commit message was generated", () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        fs.writeFileSync(path.join(repoDir, "a.txt"), "reviewed\n");
        fs.writeFileSync(path.join(repoDir, "b.txt"), "agent\n");
        yield* runGit(repoDir, ["add", "a.txt"]);
        const expectedRevision = yield* readStagedRevision(repoDir);
        const before = yield* headSha(repoDir);

        const { manager } = yield* makeManager({
          textGeneration: {
            generateCommitMessage: () =>
              Effect.sync(() => {
                spawnSync("git", ["add", "b.txt"], { cwd: repoDir });
                return { subject: "Commit the reviewed file", body: "" };
              }),
          },
        });
        const error = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit",
          stagedOnly: { expectedRevision },
        }).pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitStagedIndexChangedError);
        expect(yield* headSha(repoDir)).toBe(before);
      }),
    );

    it.effect("runs commit hooks as the regular commit path does", () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        yield* stagePartialEdit(repoDir);
        fs.writeFileSync(
          path.join(repoDir, ".git", "hooks", "pre-commit"),
          '#!/bin/sh\necho "hook: fail" >&2\nexit 1\n',
          { mode: 0o755 },
        );
        const expectedRevision = yield* readStagedRevision(repoDir);
        const before = yield* headSha(repoDir);

        const { manager } = yield* makeManager();
        const error = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit",
          commitMessage: "Commit the staged notes edit",
          stagedOnly: { expectedRevision },
        }).pipe(Effect.flip);

        expect(error.message).toContain("hook: fail");
        expect(yield* headSha(repoDir)).toBe(before);
        expect((yield* runGit(repoDir, ["diff", "--cached"])).stdout).toContain("+staged edit");
      }),
    );

    it.effect("is only accepted for commit actions", () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);

        const { manager } = yield* makeManager();
        const error = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "push",
          stagedOnly: { expectedRevision: "0".repeat(64) },
        }).pipe(Effect.flip);

        expect(error.message).toContain("only supported for commit actions");
      }),
    );
  });

  it.effect("creates feature branch, commits, and pushes with featureBranch option", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      fs.writeFileSync(path.join(repoDir, "README.md"), "hello\nfeature-branch\n");
      let generatedCount = 0;

      const { manager } = yield* makeManager({
        textGeneration: {
          generateCommitMessage: (input) =>
            Effect.sync(() => {
              generatedCount += 1;
              return {
                subject: "Implement stacked git actions",
                body: "",
                ...(input.includeBranch ? { branch: "feature/implement-stacked-git-actions" } : {}),
              };
            }),
        },
      });
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push",
        featureBranch: true,
      });

      expect(result.branch.status).toBe("created");
      expect(result.branch.name).toBe("feature/implement-stacked-git-actions");
      expect(result.commit.status).toBe("created");
      expect(result.push.status).toBe("pushed");
      expect(result.toast).toMatchObject({
        description: "Implement stacked git actions",
        cta: {
          kind: "run_action",
          label: "Create PR",
          action: {
            kind: "create_pr",
          },
        },
      });
      expect(result.toast.title).toMatch(
        /^Pushed [0-9a-f]{7} to origin\/feature\/implement-stacked-git-actions$/,
      );
      expect(
        yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]).pipe(
          Effect.map((result) => result.stdout.trim()),
        ),
      ).toBe("feature/implement-stacked-git-actions");

      const mainSha = yield* runGit(repoDir, ["rev-parse", "main"]).pipe(
        Effect.map((r) => r.stdout.trim()),
      );
      const mergeBase = yield* runGit(repoDir, ["merge-base", "main", "HEAD"]).pipe(
        Effect.map((r) => r.stdout.trim()),
      );
      expect(mergeBase).toBe(mainSha);
      expect(generatedCount).toBe(1);
    }),
  );

  it.effect("featureBranch uses custom commit message and derives branch name", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      fs.writeFileSync(path.join(repoDir, "README.md"), "hello\ncustom-feature\n");
      let generatedCount = 0;

      const { manager } = yield* makeManager({
        textGeneration: {
          generateCommitMessage: (input) =>
            Effect.sync(() => {
              generatedCount += 1;
              return {
                subject: "unused",
                body: "",
                ...(input.includeBranch ? { branch: "feature/unused" } : {}),
              };
            }),
        },
      });
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit",
        featureBranch: true,
        commitMessage: "feat: custom summary line\n\n- details from user",
      });

      expect(result.branch.status).toBe("created");
      expect(result.branch.name).toBe("feature/feat-custom-summary-line");
      expect(result.commit.status).toBe("created");
      expect(result.commit.subject).toBe("feat: custom summary line");
      expect(generatedCount).toBe(0);

      const mainSha = yield* runGit(repoDir, ["rev-parse", "main"]).pipe(
        Effect.map((r) => r.stdout.trim()),
      );
      const mergeBase = yield* runGit(repoDir, ["merge-base", "main", result.branch.name!]).pipe(
        Effect.map((r) => r.stdout.trim()),
      );
      expect(mergeBase).toBe(mainSha);
    }),
  );

  it.effect("skips commit when there are no uncommitted changes", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);

      const { manager } = yield* makeManager();
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit",
      });

      expect(result.branch.status).toBe("skipped_not_requested");
      expect(result.commit.status).toBe("skipped_no_changes");
      expect(result.push.status).toBe("skipped_not_requested");
      expect(result.pr.status).toBe("skipped_not_requested");
    }),
  );

  it.effect("featureBranch returns error when worktree is clean", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);

      const { manager } = yield* makeManager();
      const errorMessage = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit",
        featureBranch: true,
      }).pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );

      expect(errorMessage).toContain("no changes to commit");
    }),
  );

  it.effect("commits and pushes with upstream auto-setup when needed", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/stacked-flow"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      fs.writeFileSync(path.join(repoDir, "feature.txt"), "feature\n");

      const { manager } = yield* makeManager();
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push",
      });

      expect(result.branch.status).toBe("skipped_not_requested");
      expect(result.commit.status).toBe("created");
      expect(result.push.status).toBe("pushed");
      expect(result.push.setUpstream).toBe(true);
      expect(
        yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "@{upstream}"]).pipe(
          Effect.map((result) => result.stdout.trim()),
        ),
      ).toBe("origin/feature/stacked-flow");
    }),
  );

  it.effect(
    "pushes and creates PR from a no-upstream branch when local commits are ahead of base",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        yield* runGit(repoDir, ["checkout", "-b", "feature/no-upstream-pr"]);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        fs.writeFileSync(path.join(repoDir, "feature.txt"), "feature\n");

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            prListSequence: [
              "[]",
              JSON.stringify([
                {
                  number: 77,
                  title: "Add no-upstream PR flow",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/77",
                  baseRefName: "main",
                  headRefName: "feature/no-upstream-pr",
                },
              ]),
            ],
          },
        });

        const result = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit_push_pr",
        });

        expect(result.branch.status).toBe("skipped_not_requested");
        expect(result.commit.status).toBe("created");
        expect(result.push.status).toBe("pushed");
        expect(result.push.setUpstream).toBe(true);
        expect(result.pr.status).toBe("created");
        expect(
          yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "@{upstream}"]).pipe(
            Effect.map((result) => result.stdout.trim()),
          ),
        ).toBe("origin/feature/no-upstream-pr");
        expect(
          ghCalls.some((call) =>
            call.includes("pr create --base main --head feature/no-upstream-pr"),
          ),
        ).toBe(true);
      }),
  );

  it.effect("skips push when branch is already up to date", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/up-to-date"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/up-to-date"]);

      const { manager } = yield* makeManager();
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push",
      });

      expect(result.branch.status).toBe("skipped_not_requested");
      expect(result.commit.status).toBe("skipped_no_changes");
      expect(result.push.status).toBe("skipped_up_to_date");
    }),
  );

  it.effect("pushes existing clean commits without rerunning commit logic", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/push-only"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      fs.writeFileSync(path.join(repoDir, "push-only.txt"), "push only\n");
      yield* runGit(repoDir, ["add", "push-only.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Push only branch"]);

      const { manager } = yield* makeManager();
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "push",
      });

      expect(result.commit.status).toBe("skipped_not_requested");
      expect(result.commit.commitSha).toMatch(/^[a-f0-9]{40}$/);
      expect(result.push.status).toBe("pushed");
      expect(result.pr.status).toBe("skipped_not_requested");
      expect(
        yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "@{upstream}"]).pipe(
          Effect.map((output) => output.stdout.trim()),
        ),
      ).toBe("origin/feature/push-only");
    }),
  );

  it.effect("pushes existing commits without committing dirty worktree changes", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/push-dirty"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      fs.writeFileSync(path.join(repoDir, "push-dirty.txt"), "push dirty\n");
      yield* runGit(repoDir, ["add", "push-dirty.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Push dirty branch"]);
      fs.mkdirSync(path.join(repoDir, ".vercel"));
      fs.writeFileSync(path.join(repoDir, ".vercel", "project.json"), "{}\n");

      const { manager } = yield* makeManager();
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "push",
      });

      expect(result.commit.status).toBe("skipped_not_requested");
      expect(result.push.status).toBe("pushed");
      expect(result.pr.status).toBe("skipped_not_requested");
      expect(
        yield* runGit(repoDir, ["status", "--porcelain"]).pipe(
          Effect.map((output) => output.stdout.trim()),
        ),
      ).toContain("?? .vercel/");
      expect(
        yield* runGit(remoteDir, ["log", "-1", "--pretty=%s", "feature/push-dirty"]).pipe(
          Effect.map((output) => output.stdout.trim()),
        ),
      ).toBe("Push dirty branch");
    }),
  );

  it.effect("create_pr pushes a clean branch before creating the PR when needed", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/create-pr-only"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      fs.writeFileSync(path.join(repoDir, "create-pr-only.txt"), "create pr\n");
      yield* runGit(repoDir, ["add", "create-pr-only.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Create PR only branch"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            "[]",
            JSON.stringify([
              {
                number: 303,
                title: "Create PR only branch",
                url: "https://github.com/pingdotgg/codething-mvp/pull/303",
                baseRefName: "main",
                headRefName: "feature/create-pr-only",
              },
            ]),
          ],
        },
      });

      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "create_pr",
      });

      expect(result.commit.status).toBe("skipped_not_requested");
      expect(result.push.status).toBe("pushed");
      expect(result.push.setUpstream).toBe(true);
      expect(result.pr.status).toBe("created");
      expect(result.pr.number).toBe(303);
      expect(
        ghCalls.some((call) =>
          call.includes("pr create --base main --head feature/create-pr-only"),
        ),
      ).toBe(true);
    }),
  );

  it.effect("create_pr falls back to main when source control provider detection fails", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/provider-fallback"]);
      fs.writeFileSync(path.join(repoDir, "provider-fallback.txt"), "fallback\n");
      yield* runGit(repoDir, ["add", "provider-fallback.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Provider fallback"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            "[]",
            JSON.stringify([
              {
                number: 404,
                title: "Provider fallback",
                url: "https://github.com/pingdotgg/codething-mvp/pull/404",
                baseRefName: "main",
                headRefName: "feature/provider-fallback",
              },
            ]),
          ],
        },
      });

      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "create_pr",
      });

      expect(result.pr.status).toBe("created");
      expect(result.pr.number).toBe(404);
      expect(
        ghCalls.some((call) =>
          call.includes("pr create --base main --head feature/provider-fallback"),
        ),
      ).toBe(true);
    }),
  );

  it.effect("returns existing PR metadata for commit/push/pr action", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/existing-pr"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/existing-pr"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 42,
                title: "Existing PR",
                url: "https://github.com/pingdotgg/codething-mvp/pull/42",
                baseRefName: "main",
                headRefName: "feature/existing-pr",
              },
            ]),
          ],
        },
      });
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push_pr",
      });

      expect(result.branch.status).toBe("skipped_not_requested");
      expect(result.pr.status).toBe("opened_existing");
      expect(result.pr.number).toBe(42);
      expect(result.toast).toEqual({
        title: "Opened PR #42",
        description: "Existing PR",
        cta: {
          kind: "open_pr",
          label: "View PR",
          url: "https://github.com/pingdotgg/codething-mvp/pull/42",
        },
      });
      expect(ghCalls.some((call) => call.startsWith("pr view "))).toBe(false);
    }),
  );

  it.effect(
    "returns existing cross-repo PR metadata using the fork owner selector",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        yield* runGit(repoDir, ["checkout", "-b", "statemachine"]);
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
        yield* runGit(repoDir, ["push", "-u", "fork-seed", "statemachine"]);
        yield* runGit(repoDir, [
          "config",
          "remote.fork-seed.url",
          "git@github.com:octocat/codething-mvp.git",
        ]);
        // Keep pushes inside the fixture while retaining fork metadata for gh.
        yield* runGit(repoDir, ["config", "remote.fork-seed.pushurl", forkDir]);

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            prListSequence: [
              JSON.stringify([]),
              JSON.stringify([
                {
                  number: 142,
                  title: "Existing fork PR",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/142",
                  baseRefName: "main",
                  headRefName: "statemachine",
                  state: "OPEN",
                  isCrossRepository: true,
                  headRepository: {
                    nameWithOwner: "octocat/codething-mvp",
                  },
                  headRepositoryOwner: {
                    login: "octocat",
                  },
                },
              ]),
            ],
          },
        });

        const result = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit_push_pr",
        });

        expect(result.pr.status).toBe("opened_existing");
        expect(result.pr.number).toBe(142);
        expect(
          ghCalls.some((call) =>
            call.includes("pr list --head octocat:statemachine --state open --limit 1"),
          ),
        ).toBe(true);
        expect(ghCalls.some((call) => call.startsWith("pr create "))).toBe(false);
      }),
    12_000,
  );

  it.effect(
    "returns the correct existing PR when a slash remote checks out to a synthetic local alias",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const upstreamDir = yield* createBareRemote();
        yield* configureRemote(repoDir, "origin", originDir, "origin");
        yield* configureRemote(repoDir, "my-org/upstream", upstreamDir, "my-org/upstream");

        yield* runGit(repoDir, ["checkout", "-b", "effect-atom"]);
        yield* runGit(repoDir, ["push", "-u", "origin", "effect-atom"]);
        yield* runGit(repoDir, ["push", "-u", "my-org/upstream", "effect-atom"]);
        yield* runGit(repoDir, [
          "config",
          "remote.origin.url",
          "git@github.com:pingdotgg/codething-mvp.git",
        ]);
        yield* runGit(repoDir, ["config", "remote.origin.pushurl", originDir]);
        yield* runGit(repoDir, [
          "config",
          "remote.my-org/upstream.url",
          "git@github.com:pingdotgg/codething-mvp.git",
        ]);
        yield* runGit(repoDir, ["config", "remote.my-org/upstream.pushurl", upstreamDir]);
        yield* runGit(repoDir, ["checkout", "main"]);
        yield* runGit(repoDir, ["branch", "-D", "effect-atom"]);
        yield* runGit(repoDir, ["checkout", "--track", "my-org/upstream/effect-atom"]);
        fs.writeFileSync(path.join(repoDir, "changes.txt"), "change\n");
        yield* runGit(repoDir, ["add", "changes.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Feature commit"]);

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            prListByHeadSelector: {
              "effect-atom": JSON.stringify([
                {
                  number: 1618,
                  title: "Correct PR",
                  url: "https://github.com/pingdotgg/ryco/pull/1618",
                  baseRefName: "main",
                  headRefName: "effect-atom",
                },
              ]),
              "upstream/effect-atom": JSON.stringify([
                {
                  number: 1518,
                  title: "Wrong PR",
                  url: "https://github.com/pingdotgg/ryco/pull/1518",
                  baseRefName: "main",
                  headRefName: "upstream/effect-atom",
                },
              ]),
              "pingdotgg:effect-atom": JSON.stringify([]),
              "my-org/upstream:effect-atom": JSON.stringify([]),
              "pingdotgg:upstream/effect-atom": JSON.stringify([
                {
                  number: 1518,
                  title: "Wrong PR",
                  url: "https://github.com/pingdotgg/ryco/pull/1518",
                  baseRefName: "main",
                  headRefName: "upstream/effect-atom",
                },
              ]),
              "my-org/upstream:upstream/effect-atom": JSON.stringify([
                {
                  number: 1518,
                  title: "Wrong PR",
                  url: "https://github.com/pingdotgg/ryco/pull/1518",
                  baseRefName: "main",
                  headRefName: "upstream/effect-atom",
                },
              ]),
            },
          },
        });

        const result = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit_push_pr",
        });

        expect(result.pr.status).toBe("opened_existing");
        expect(result.pr.number).toBe(1618);
        expect(ghCalls.some((call) => call.includes("pr list --head upstream/effect-atom "))).toBe(
          false,
        );
      }),
    20_000,
  );

  it.effect(
    "prefers owner-qualified selectors before bare branch names for cross-repo PRs",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        yield* runGit(repoDir, ["checkout", "-b", "statemachine"]);
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
        yield* runGit(repoDir, ["push", "-u", "fork-seed", "statemachine"]);
        yield* runGit(repoDir, ["checkout", "-b", "ryco/pr-142/statemachine"]);
        yield* runGit(repoDir, ["branch", "--set-upstream-to", "fork-seed/statemachine"]);
        yield* runGit(repoDir, [
          "config",
          "remote.fork-seed.url",
          "git@github.com:octocat/codething-mvp.git",
        ]);

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            prListByHeadSelector: {
              "ryco/pr-142/statemachine": JSON.stringify([]),
              statemachine: JSON.stringify([
                {
                  number: 41,
                  title: "Unrelated same-repo PR",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/41",
                  baseRefName: "main",
                  headRefName: "statemachine",
                },
              ]),
              "octocat:statemachine": JSON.stringify([
                {
                  number: 142,
                  title: "Existing fork PR",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/142",
                  baseRefName: "main",
                  headRefName: "statemachine",
                  state: "OPEN",
                  isCrossRepository: true,
                  headRepository: {
                    nameWithOwner: "octocat/codething-mvp",
                  },
                  headRepositoryOwner: {
                    login: "octocat",
                  },
                },
              ]),
              "fork-seed:statemachine": JSON.stringify([]),
            },
          },
        });

        const result = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit_push_pr",
        });

        expect(result.pr.status).toBe("opened_existing");
        expect(result.pr.number).toBe(142);

        const ownerSelectorCallIndex = ghCalls.findIndex((call) =>
          call.includes("pr list --head octocat:statemachine --state open --limit 1"),
        );
        expect(ownerSelectorCallIndex).toBeGreaterThanOrEqual(0);
        expect(ghCalls.some((call) => call.startsWith("pr create "))).toBe(false);
      }),
    12_000,
  );

  it.effect(
    "stops probing head selectors after finding an existing PR",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        yield* runGit(repoDir, ["checkout", "-b", "statemachine"]);
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
        yield* runGit(repoDir, ["push", "-u", "fork-seed", "statemachine"]);
        yield* runGit(repoDir, ["checkout", "-b", "ryco/pr-142/statemachine"]);
        yield* runGit(repoDir, ["branch", "--set-upstream-to", "fork-seed/statemachine"]);
        yield* runGit(repoDir, [
          "config",
          "remote.fork-seed.url",
          "git@github.com:octocat/codething-mvp.git",
        ]);

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            prListByHeadSelector: {
              "octocat:statemachine": JSON.stringify([
                {
                  number: 142,
                  title: "Existing fork PR",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/142",
                  baseRefName: "main",
                  headRefName: "statemachine",
                  state: "OPEN",
                  isCrossRepository: true,
                  headRepository: {
                    nameWithOwner: "octocat/codething-mvp",
                  },
                  headRepositoryOwner: {
                    login: "octocat",
                  },
                },
              ]),
              "fork-seed:statemachine": JSON.stringify([]),
              "ryco/pr-142/statemachine": JSON.stringify([]),
              statemachine: JSON.stringify([]),
            },
          },
        });

        const result = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit_push_pr",
        });

        expect(result.pr.status).toBe("opened_existing");
        expect(result.pr.number).toBe(142);

        const openLookupCalls = ghCalls.filter((call) => call.includes("--state open --limit 1"));
        expect(openLookupCalls).toHaveLength(1);
        expect(openLookupCalls[0]).toContain(
          "pr list --head octocat:statemachine --state open --limit 1",
        );
      }),
    12_000,
  );

  it.effect("creates PR when one does not already exist", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature-create-pr"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      fs.writeFileSync(path.join(repoDir, "changes.txt"), "change\n");
      yield* runGit(repoDir, ["add", "changes.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Feature commit"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature-create-pr"]);
      yield* runGit(repoDir, ["config", "branch.feature-create-pr.gh-merge-base", "main"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            "[]",
            JSON.stringify([
              {
                number: 88,
                title: "Add stacked git actions",
                url: "https://github.com/pingdotgg/codething-mvp/pull/88",
                baseRefName: "main",
                headRefName: "feature-create-pr",
              },
            ]),
          ],
        },
      });
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push_pr",
      });

      expect(result.branch.status).toBe("skipped_not_requested");
      expect(result.pr.status).toBe("created");
      expect(result.pr.number).toBe(88);
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toHaveLength(2);
      expect(
        ghCalls.some((call) => call.includes("pr create --base main --head feature-create-pr")),
      ).toBe(true);
      expect(ghCalls.some((call) => call.startsWith("pr view "))).toBe(false);
    }),
  );

  for (const baseAdvances of [false, true]) {
    it.effect(
      `generates PR content from branch changes with ${baseAdvances ? "a diverged" : "an ancestor"} base`,
      () =>
        Effect.gen(function* () {
          const repoDir = yield* makeTempDir("ryco-git-manager-");
          yield* initRepo(repoDir);
          yield* runGit(repoDir, ["checkout", "-b", "feature/pr-context"]);
          fs.writeFileSync(path.join(repoDir, "feature.txt"), "feature change\n");
          yield* runGit(repoDir, ["add", "feature.txt"]);
          yield* runGit(repoDir, ["commit", "-m", "Feature commit"]);

          if (baseAdvances) {
            yield* runGit(repoDir, ["checkout", "main"]);
            fs.writeFileSync(path.join(repoDir, "base-only.txt"), "unrelated base addition\n");
            fs.writeFileSync(path.join(repoDir, "README.md"), "unrelated base edit\n");
            yield* runGit(repoDir, ["add", "."]);
            yield* runGit(repoDir, ["commit", "-m", "Unrelated base commit"]);
            yield* runGit(repoDir, ["checkout", "feature/pr-context"]);
          }

          const remoteDir = yield* createBareRemote();
          yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
          yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-context"]);
          yield* runGit(repoDir, ["config", "branch.feature/pr-context.gh-merge-base", "main"]);

          const generatedInputs: Parameters<FakeGitTextGeneration["generatePrContent"]>[0][] = [];
          const { manager } = yield* makeManager({
            ghScenario: { prListSequence: ["[]", "[]"] },
            textGeneration: {
              generatePrContent: (input) => {
                generatedInputs.push(input);
                return Effect.succeed({ title: "Feature PR", body: "Feature body" });
              },
            },
          });
          const result = yield* runStackedAction(manager, {
            cwd: repoDir,
            action: "commit_push_pr",
          });

          expect(result.pr.status).toBe("created");
          expect(generatedInputs).toHaveLength(1);
          const generated = generatedInputs[0]!;
          expect(generated.baseBranch).toBe("main");
          expect(generated.commitSummary).toContain("Feature commit");
          expect(generated.commitSummary).not.toContain("Initial commit");
          expect(generated.commitSummary).not.toContain("Unrelated base commit");
          expect(generated.diffSummary).toContain("feature.txt");
          expect(generated.diffSummary).toContain("1 file changed, 1 insertion(+)");
          expect(generated.diffPatch).toContain("+feature change");
          for (const diff of [generated.diffSummary, generated.diffPatch]) {
            expect(diff).not.toContain("base-only.txt");
            expect(diff).not.toContain("README.md");
          }
        }),
    );
  }

  it.effect("passes the configured writing instructions to commit and PR generation", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/instructions"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/instructions"]);
      yield* runGit(repoDir, ["config", "branch.feature/instructions.gh-merge-base", "main"]);
      fs.writeFileSync(path.join(repoDir, "feature.txt"), "feature change\n");

      const commitPolicies: Array<TextGenerationPolicy | undefined> = [];
      const prPolicies: Array<TextGenerationPolicy | undefined> = [];
      const { manager } = yield* makeManager({
        ghScenario: { prListSequence: ["[]", "[]"] },
        settingsPatch: {
          commitMessageInstructions: "  Use Conventional Commits.  ",
          pullRequestInstructions: "Add a Before / After section when the UI changed.",
        },
        textGeneration: {
          generateCommitMessage: (input) => {
            commitPolicies.push(input.policy);
            return Effect.succeed({ subject: "feat: add feature", body: "" });
          },
          generatePrContent: (input) => {
            prPolicies.push(input.policy);
            return Effect.succeed({ title: "Add feature", body: "Feature body" });
          },
        },
      });
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push_pr",
      });

      expect(result.commit.status).toBe("created");
      expect(result.pr.status).toBe("created");
      expect(commitPolicies.map((policy) => policy?.commitInstructions)).toEqual([
        "Use Conventional Commits.",
      ]);
      expect(prPolicies.map((policy) => policy?.changeRequestInstructions)).toEqual([
        "Add a Before / After section when the UI changed.",
      ]);
    }),
  );

  /** Commits "Add login page" and "Fix logout redirect" on main; an uncommitted change on a branch. */
  const makeWritingStyleFixture = Effect.gen(function* () {
    const repoDir = yield* makeTempDir("ryco-git-manager-");
    yield* initRepo(repoDir);
    for (const [file, subject] of [
      ["login.txt", "Add login page"],
      ["logout.txt", "Fix logout redirect"],
    ] as const) {
      fs.writeFileSync(path.join(repoDir, file), `${file}\n`);
      yield* runGit(repoDir, ["add", file]);
      yield* runGit(repoDir, ["commit", "-m", subject]);
    }
    yield* runGit(repoDir, ["checkout", "-b", "feature/writing"]);
    fs.writeFileSync(path.join(repoDir, "feature.txt"), "feature change\n");
    return repoDir;
  });

  const recordCommitPolicies = () => {
    const policies: Array<TextGenerationPolicy | undefined> = [];
    return {
      policies,
      textGeneration: {
        generateCommitMessage: (input: { policy?: TextGenerationPolicy | undefined }) => {
          policies.push(input.policy);
          return Effect.succeed({ subject: "Add feature", body: "" });
        },
      },
    };
  };

  const isExampleRead = (input: GitVcsDriver.ExecuteGitInput) =>
    input.operation.startsWith("repositoryWritingExamples.");

  it.effect("feeds the default branch's recent subjects to repository-style commits", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeWritingStyleFixture;
      const recorded = recordCommitPolicies();
      const exampleReads: string[] = [];
      const { manager } = yield* makeManager({
        textGeneration: recorded.textGeneration,
        gitExecute: (input, execute) => {
          if (isExampleRead(input)) exampleReads.push(input.operation);
          return execute(input);
        },
      });

      const result = yield* runStackedAction(manager, { cwd: repoDir, action: "commit" });

      expect(result.commit.status).toBe("created");
      expect(recorded.policies).toHaveLength(1);
      expect(recorded.policies[0]).toMatchObject({
        kind: "repo_conventions",
        repositoryExamples: {
          commitSubjects: ["Fix logout redirect", "Add login page", "Initial commit"],
          pullRequestTitles: [],
        },
      });
      // One ref listing and one log: three subjects are enough, so no merge-workflow fallback.
      expect(exampleReads).toEqual([
        "repositoryWritingExamples.refs",
        "repositoryWritingExamples.firstParentLog",
      ]);
    }),
  );

  it.effect("writes a worktree checkout's commits in its project's style", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeWritingStyleFixture;
      const worktreeDir = path.join(yield* makeTempDir("ryco-git-manager-wt-"), "workspace");
      yield* runGit(repoDir, ["worktree", "add", "-b", "feature/workspace", worktreeDir, "main"]);
      fs.writeFileSync(path.join(worktreeDir, "workspace.txt"), "workspace change\n");
      const projectId = ProjectId.make("writing-project");
      const recorded = recordCommitPolicies();
      const exampleReads: string[] = [];
      const { manager } = yield* makeManager({
        settingsPatch: {
          gitWritingStyle: "repository",
          projectGitWritingStyle: { [projectId]: "conventional", other: "default" },
        },
        textGeneration: recorded.textGeneration,
        gitExecute: (input, execute) => {
          if (isExampleRead(input)) exampleReads.push(input.operation);
          return execute(input);
        },
      });

      yield* runStackedAction(
        manager,
        { cwd: worktreeDir, action: "commit" },
        { checkoutProjectId: Effect.succeed(projectId) },
      );

      expect(recorded.policies).toHaveLength(1);
      expect(recorded.policies[0]?.kind).toBe("conventional_commits");
      expect(recorded.policies[0]?.commitStyle).toContain("Conventional Commits");
      expect(recorded.policies[0]).not.toHaveProperty("repositoryExamples");
      // Conventional Commits reads nothing from the repository.
      expect(exampleReads).toEqual([]);
    }),
  );

  it.effect("reads no examples for a custom commit message", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeWritingStyleFixture;
      const recorded = recordCommitPolicies();
      const exampleReads: string[] = [];
      let projectReads = 0;
      const { manager } = yield* makeManager({
        textGeneration: recorded.textGeneration,
        gitExecute: (input, execute) => {
          if (isExampleRead(input)) exampleReads.push(input.operation);
          return execute(input);
        },
      });

      const result = yield* runStackedAction(
        manager,
        { cwd: repoDir, action: "commit", commitMessage: "Write my own message" },
        {
          checkoutProjectId: Effect.sync(() => {
            projectReads++;
            return null;
          }),
        },
      );

      expect(result.commit).toMatchObject({ status: "created", subject: "Write my own message" });
      expect(recorded.policies).toEqual([]);
      expect(exampleReads).toEqual([]);
      expect(projectReads).toBe(0);
    }),
  );

  it.effect("still commits when the example read fails", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeWritingStyleFixture;
      const recorded = recordCommitPolicies();
      const { manager } = yield* makeManager({
        textGeneration: recorded.textGeneration,
        gitExecute: (input, execute) =>
          input.operation === "repositoryWritingExamples.firstParentLog"
            ? Effect.fail(
                new GitCommandError({
                  operation: input.operation,
                  command: "git log",
                  cwd: input.cwd,
                  detail: "simulated failure",
                }),
              )
            : execute(input),
      });

      const result = yield* runStackedAction(manager, { cwd: repoDir, action: "commit" });

      expect(result.commit.status).toBe("created");
      expect(recorded.policies[0]).toMatchObject({
        kind: "repo_conventions",
        repositoryExamples: { commitSubjects: [], pullRequestTitles: [] },
      });
    }),
  );

  it.effect("still commits with the user's instructions when the writing style fails to load", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeWritingStyleFixture;
      const recorded = recordCommitPolicies();
      const exampleReads: string[] = [];
      let loads = 0;
      const { manager } = yield* makeManager({
        settingsPatch: { commitMessageInstructions: "  Mention the ticket.  " },
        textGeneration: recorded.textGeneration,
        gitExecute: (input, execute) => {
          if (isExampleRead(input)) exampleReads.push(input.operation);
          return execute(input);
        },
        // An update replaced the running server's files, so the lazy chunk is gone.
        importGitWritingPolicy: () => {
          loads++;
          return Promise.reject(new Error("Cannot find module './gitWritingPolicy-abc123.mjs'"));
        },
      });

      const result = yield* runStackedAction(manager, { cwd: repoDir, action: "commit" });

      expect(result.commit.status).toBe("created");
      expect(recorded.policies).toEqual([
        {
          kind: "custom",
          inferRepositoryConventions: false,
          commitInstructions: "Mention the ticket.",
        },
      ]);
      expect(exampleReads).toEqual([]);
      expect(loads).toBe(1);
    }),
  );

  it.effect("takes only merged pull request titles from the index a status read loaded", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeWritingStyleFixture;
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "origin", "main"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/writing"]);
      yield* runGit(repoDir, ["remote", "set-url", "origin", "https://github.com/acme/app.git"]);
      const listed = (number: number, title: string, state: "OPEN" | "MERGED" | "CLOSED") => ({
        number,
        title,
        url: `https://github.com/acme/app/pull/${number}`,
        baseRefName: "main",
        headRefName: `other/${number}`,
        state,
        updatedAt: `2026-10-${String(number).padStart(2, "0")}T07:00:00Z`,
        isCrossRepository: false,
      });
      const recorded = recordCommitPolicies();
      const { manager, ghCalls } = yield* makeManager({
        detectSourceControlFromRemotes: true,
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              listed(14, "Open from a stranger", "OPEN"),
              listed(13, "Remember the reading position", "MERGED"),
              listed(12, "Closed attempt", "CLOSED"),
              listed(11, "Hide credentials in diagnostics", "MERGED"),
            ]),
          ],
        },
        textGeneration: recorded.textGeneration,
      });

      yield* manager.remoteStatus({ cwd: repoDir });
      const listingCalls = ghCalls.length;
      yield* runStackedAction(manager, { cwd: repoDir, action: "commit" });

      expect(recorded.policies[0]?.repositoryExamples).toEqual({
        commitSubjects: ["Fix logout redirect", "Add login page", "Initial commit"],
        pullRequestTitles: ["Remember the reading position", "Hide credentials in diagnostics"],
      });
      // The titles came from the loaded index: generation asked the forge nothing.
      expect(ghCalls.slice(listingCalls).filter((call) => call.startsWith("pr list "))).toEqual([]);
    }),
  );

  it.effect("gives the pull request its writing policy when there was nothing to commit", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeWritingStyleFixture;
      yield* runGit(repoDir, ["add", "feature.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Add feature"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "origin", "main"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/writing"]);
      const prPolicies: Array<TextGenerationPolicy | undefined> = [];
      let commitGenerations = 0;
      const { manager } = yield* makeManager({
        ghScenario: { prListSequence: ["[]", "[]"] },
        textGeneration: {
          generateCommitMessage: () => {
            commitGenerations++;
            return Effect.succeed({ subject: "Unused", body: "" });
          },
          generatePrContent: (input) => {
            prPolicies.push(input.policy);
            return Effect.succeed({ title: "Add feature", body: "Feature body" });
          },
        },
      });

      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push_pr",
      });

      // The commit step did not wait for the policy it started; the pull request step used it.
      expect(result.commit.status).toBe("skipped_no_changes");
      expect(result.pr.status).toBe("created");
      expect(commitGenerations).toBe(0);
      expect(prPolicies).toHaveLength(1);
      expect(prPolicies[0]).toMatchObject({
        kind: "repo_conventions",
        repositoryExamples: {
          commitSubjects: ["Fix logout redirect", "Add login page", "Initial commit"],
          pullRequestTitles: [],
        },
      });
    }),
  );

  /**
   * `main` (pushed) holds the given template files; `feature/templates` (pushed, nothing left to
   * commit) changes them, so a read of the wrong tree shows.
   */
  const makeTemplateFixture = (templates: Record<string, string>) =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const write = (files: Record<string, string>) => {
        for (const [file, content] of Object.entries(files)) {
          fs.mkdirSync(path.dirname(path.join(repoDir, file)), { recursive: true });
          fs.writeFileSync(path.join(repoDir, file), content);
        }
      };
      write(templates);
      yield* runGit(repoDir, ["add", "-A"]);
      yield* runGit(repoDir, ["commit", "-m", "Add templates"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/templates"]);
      write(
        Object.fromEntries(
          Object.keys(templates).map((file) => [file, "Changed on the feature branch.\n"]),
        ),
      );
      fs.writeFileSync(path.join(repoDir, "feature.txt"), "feature change\n");
      yield* runGit(repoDir, ["add", "-A"]);
      yield* runGit(repoDir, ["commit", "-m", "Add feature"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/templates"]);
      return repoDir;
    });

  const createPullRequestWithTemplates = (
    repoDir: string,
    options: {
      readonly settingsPatch?: ServerSettingsPatch;
      readonly gitOperations?: Array<string>;
      readonly checkoutProjectId?: string;
    } = {},
  ) =>
    Effect.gen(function* () {
      const prPolicies: Array<TextGenerationPolicy | undefined> = [];
      const { manager } = yield* makeManager({
        ghScenario: { prListSequence: ["[]", "[]"] },
        ...(options.settingsPatch ? { settingsPatch: options.settingsPatch } : {}),
        gitExecute: (command, execute) => {
          options.gitOperations?.push(command.operation);
          return execute(command);
        },
        textGeneration: {
          generatePrContent: (input) => {
            prPolicies.push(input.policy);
            return Effect.succeed({ title: "Add feature", body: "Feature body" });
          },
        },
      });
      const result = yield* runStackedAction(
        manager,
        { cwd: repoDir, action: "commit_push_pr" },
        options.checkoutProjectId === undefined
          ? undefined
          : { checkoutProjectId: Effect.succeed(options.checkoutProjectId) },
      );
      expect(result.pr.status).toBe("created");
      expect(prPolicies).toHaveLength(1);
      return { policy: prPolicies[0], manager };
    });

  it.effect("fills generated pull request descriptions from the base branch's template", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTemplateFixture({
        ".github/pull_request_template.md": "## What changed\n\n## How to test\n",
      });
      const { policy, manager } = yield* createPullRequestWithTemplates(repoDir);
      expect(policy?.changeRequestTemplate).toMatchObject({
        path: ".github/pull_request_template.md",
        body: "## What changed\n\n## How to test",
      });
      expect(policy?.changeRequestTemplate?.rules.length).toBeGreaterThan(0);
      // The writing style stays as it was; the template is added to it.
      expect(policy?.kind).toBe("repo_conventions");

      // The create dialog lists the same base tree's templates.
      expect(
        yield* manager.listChangeRequestTemplates({ cwd: repoDir, baseRefName: "main" }),
      ).toEqual({
        templates: [
          {
            path: ".github/pull_request_template.md",
            name: "Default",
            isDefault: true,
            body: "## What changed\n\n## How to test",
            truncated: false,
          },
        ],
        generationTemplatePath: ".github/pull_request_template.md",
      });
    }),
  );

  it.effect("reads no template when pull request templates are off", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTemplateFixture({
        ".github/pull_request_template.md": "## What changed\n",
      });
      const gitOperations: Array<string> = [];
      const { policy } = yield* createPullRequestWithTemplates(repoDir, {
        settingsPatch: { pullRequestTemplates: false, gitWritingStyle: "default" },
        gitOperations,
      });
      expect(policy).toBeUndefined();
      expect(
        gitOperations.filter((operation) => operation.startsWith("changeRequestTemplates.")),
      ).toEqual([]);
    }),
  );

  it.effect("follows the checkout's project when it turns pull request templates off", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTemplateFixture({
        ".github/pull_request_template.md": "## What changed\n",
      });
      const gitOperations: Array<string> = [];
      const { policy } = yield* createPullRequestWithTemplates(repoDir, {
        settingsPatch: {
          pullRequestTemplates: true,
          gitWritingStyle: "default",
          projectPreferences: { "project-without-templates": { pullRequestTemplates: false } },
        },
        gitOperations,
        checkoutProjectId: "project-without-templates",
      });
      expect(policy).toBeUndefined();
      expect(
        gitOperations.filter((operation) => operation.startsWith("changeRequestTemplates.")),
      ).toEqual([]);

      // Another project of the node keeps the node's setting.
      const other = yield* createPullRequestWithTemplates(
        yield* makeTemplateFixture({ ".github/pull_request_template.md": "## What changed\n" }),
        {
          settingsPatch: {
            gitWritingStyle: "default",
            projectPreferences: { "project-without-templates": { pullRequestTemplates: false } },
          },
          checkoutProjectId: "another-project",
        },
      );
      expect(other.policy?.changeRequestTemplate?.path).toBe(".github/pull_request_template.md");
    }),
  );

  it.effect("never guesses between several pull request templates", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTemplateFixture({
        ".github/PULL_REQUEST_TEMPLATE/bug.md": "## Bug\n",
        ".github/PULL_REQUEST_TEMPLATE/feature.md": "## Feature\n",
      });
      const { policy, manager } = yield* createPullRequestWithTemplates(repoDir, {
        settingsPatch: { gitWritingStyle: "default" },
      });
      expect(policy).toBeUndefined();
      const listed = yield* manager.listChangeRequestTemplates({
        cwd: repoDir,
        baseRefName: "main",
      });
      expect(listed.templates.map((template) => template.name)).toEqual(["bug", "feature"]);
      expect(listed.generationTemplatePath).toBeNull();
    }),
  );

  it.effect("keeps repository text from providers that cannot write without tools", () =>
    Effect.gen(function* () {
      const received = new Map<string, TextGenerationPolicy | undefined>();
      const instance = (id: string, gitWritingToolFree: boolean) => ({
        instanceId: ProviderInstanceId.make(id),
        // The router runs enabled instances only (#904).
        enabled: true,
        textGeneration: {
          ...createTextGeneration(),
          gitWritingToolFree,
          generateCommitMessage: (input: { policy?: TextGenerationPolicy | undefined }) => {
            received.set(id, input.policy);
            return Effect.succeed({ subject: "Add feature", body: "" });
          },
        },
      });
      const instances = new Map(
        [instance("claudeAgent", true), instance("cursor", false)].map(
          (entry) => [entry.instanceId, entry] as const,
        ),
      );
      const router = makeTextGenerationFromRegistry({
        getInstance: (id: ProviderInstanceId) => Effect.succeed(instances.get(id)),
      } as unknown as ProviderInstanceRegistryShape);

      for (const id of ["claudeAgent", "cursor"]) {
        const repoDir = yield* makeWritingStyleFixture;
        const { manager } = yield* makeManager({
          settingsPatch: {
            textGenerationModelSelection: { instanceId: ProviderInstanceId.make(id), model: "m" },
          },
          textGenerationService: router,
        });
        yield* runStackedAction(manager, { cwd: repoDir, action: "commit" });
      }

      expect(received.get("claudeAgent")?.repositoryExamples?.commitSubjects).toEqual([
        "Fix logout redirect",
        "Add login page",
        "Initial commit",
      ]);
      expect(received.get("cursor")).toMatchObject({ kind: "repo_conventions" });
      expect(received.get("cursor")).not.toHaveProperty("repositoryExamples");
    }),
  );

  for (const scenario of [
    "stale",
    "missing",
    "custom",
    "local-only",
    "explicit-local",
    "fork",
  ] as const) {
    it.effect(`generates PR content with a ${scenario} local base`, () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const baseBranch =
          scenario === "custom" || scenario === "local-only" ? "release/next" : "main";
        if (baseBranch !== "main") {
          yield* runGit(repoDir, ["branch", "-m", baseBranch]);
        }
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "upstream", remoteDir]);
        if (scenario === "fork") {
          const originDir = yield* createBareRemote();
          // Public-shaped URLs exercise repository identity; all Git I/O stays local.
          yield* runGit(repoDir, [
            "config",
            `url.${remoteDir}.insteadOf`,
            "https://github.com/contributor/repo.git",
          ]);
          yield* runGit(repoDir, [
            "config",
            `url.${originDir}.insteadOf`,
            "https://github.com/owner/repo.git",
          ]);
          yield* runGit(repoDir, [
            "remote",
            "set-url",
            "upstream",
            "https://github.com/contributor/repo.git",
          ]);
          yield* runGit(repoDir, ["remote", "add", "origin", "https://github.com/owner/repo.git"]);
          yield* runGit(repoDir, ["push", "upstream", baseBranch]);
        }
        yield* runGit(repoDir, ["checkout", "-b", "base-seed"]);
        fs.writeFileSync(path.join(repoDir, "base-only.txt"), "already on the base\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, ["commit", "-m", "Base commit"]);
        if (scenario === "local-only") {
          yield* runGit(repoDir, ["branch", "-f", baseBranch, "HEAD"]);
        } else {
          yield* runGit(repoDir, [
            "push",
            scenario === "fork" ? "origin" : "upstream",
            `HEAD:refs/heads/${baseBranch}`,
          ]);
        }
        yield* runGit(repoDir, ["checkout", "-b", "feature/pr-context"]);
        fs.writeFileSync(path.join(repoDir, "feature.txt"), "feature\n");
        yield* runGit(repoDir, ["add", "."]);
        yield* runGit(repoDir, ["commit", "-m", "Feature commit"]);
        yield* runGit(repoDir, ["push", "-u", "upstream", "feature/pr-context"]);
        if (scenario === "missing") {
          yield* runGit(repoDir, ["branch", "-D", baseBranch]);
        }
        const configuredBase =
          scenario === "explicit-local" ? `refs/heads/${baseBranch}` : baseBranch;
        if (scenario !== "missing") {
          yield* runGit(repoDir, [
            "config",
            "branch.feature/pr-context.gh-merge-base",
            configuredBase,
          ]);
        }

        const generatedInputs: Parameters<FakeGitTextGeneration["generatePrContent"]>[0][] = [];
        const { manager, ghCalls } = yield* makeManager({
          ghScenario: { prListSequence: ["[]", "[]"] },
          textGeneration: {
            generatePrContent: (input) => {
              generatedInputs.push(input);
              return Effect.succeed({ title: "Feature PR", body: "Feature body" });
            },
          },
        });
        const result = yield* runStackedAction(manager, { cwd: repoDir, action: "create_pr" });
        expect(result.pr.status).toBe("created");
        expect(generatedInputs).toHaveLength(1);
        const generated = generatedInputs[0]!;
        expect(generated.baseBranch).toBe(configuredBase);
        expect(ghCalls.some((call) => call.includes(`pr create --base ${configuredBase} `))).toBe(
          true,
        );
        expect(generated.commitSummary).toContain("Feature commit");
        expect(generated.diffPatch).toContain("+feature");
        if (scenario === "explicit-local") {
          expect(generated.commitSummary).toContain("Base commit");
          expect(generated.diffPatch).toContain("base-only.txt");
        } else {
          expect(generated.commitSummary).not.toContain("Base commit");
          expect(generated.diffSummary).toContain("1 file changed, 1 insertion(+)");
          expect(generated.diffPatch).not.toContain("base-only.txt");
        }
      }),
    );
  }

  it.effect("adds closing references for linked issues when creating a PR", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature-linked-issue"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      fs.writeFileSync(path.join(repoDir, "changes.txt"), "change\n");
      yield* runGit(repoDir, ["add", "changes.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Feature commit"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature-linked-issue"]);
      yield* runGit(repoDir, ["config", "branch.feature-linked-issue.gh-merge-base", "main"]);

      const { manager, createdPrBodies } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            "[]",
            JSON.stringify([
              {
                number: 89,
                title: "Add linked issue",
                url: "https://github.com/pingdotgg/codething-mvp/pull/89",
                baseRefName: "main",
                headRefName: "feature-linked-issue",
              },
            ]),
          ],
        },
      });
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push_pr",
        linkedIssueNumbers: [123],
      });

      expect(result.pr.status).toBe("created");
      expect(createdPrBodies).toHaveLength(1);
      expect(createdPrBodies[0]).toContain("Fixes #123");
    }),
  );

  const pushedFeatureBranch = (branch: string) =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", branch]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      fs.writeFileSync(path.join(repoDir, "changes.txt"), "change\n");
      yield* runGit(repoDir, ["add", "changes.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Feature commit"]);
      yield* runGit(repoDir, ["push", "-u", "origin", branch]);
      yield* runGit(repoDir, ["config", `branch.${branch}.gh-merge-base`, "main"]);
      return repoDir;
    });
  const createdPrList = (branch: string) =>
    JSON.stringify([
      {
        number: 90,
        title: "Created",
        url: "https://github.com/pingdotgg/codething-mvp/pull/90",
        baseRefName: "main",
        headRefName: branch,
      },
    ]);

  it.effect("opens a draft PR with the user's title and body without generating text", () =>
    Effect.gen(function* () {
      const repoDir = yield* pushedFeatureBranch("feature-own-text");
      let generated = 0;
      const { manager, ghCalls, createdPrBodies } = yield* makeManager({
        ghScenario: { prListSequence: ["[]", createdPrList("feature-own-text")] },
        textGeneration: {
          generatePrContent: () => {
            generated += 1;
            return Effect.succeed({ title: "Generated title", body: "Generated body" });
          },
        },
      });
      const stages: string[] = [];
      const result = yield* runStackedAction(
        manager,
        {
          cwd: repoDir,
          action: "create_pr",
          prTitle: "My own title",
          prBody: "My own body",
          prDraft: true,
          linkedIssueNumbers: [7],
        },
        {
          progressReporter: {
            publish: (event) =>
              Effect.sync(() => {
                if (event.kind === "phase_started") stages.push(event.label);
              }),
          },
        },
      );

      expect(result.pr.status).toBe("created");
      expect(generated).toBe(0);
      expect(stages.some((label) => label.startsWith("Generating"))).toBe(false);
      const create = ghCalls.find((call) => call.startsWith("pr create "));
      expect(create).toContain("--title My own title");
      expect(create?.endsWith("--draft")).toBe(true);
      expect(createdPrBodies).toEqual([expect.stringContaining("My own body")]);
      expect(createdPrBodies[0]).toContain("Fixes #7");
    }),
  );

  it.effect("generates only the PR text the user left empty and opens it ready", () =>
    Effect.gen(function* () {
      const repoDir = yield* pushedFeatureBranch("feature-own-title");
      let generated = 0;
      const { manager, ghCalls, createdPrBodies } = yield* makeManager({
        ghScenario: { prListSequence: ["[]", createdPrList("feature-own-title")] },
        textGeneration: {
          generatePrContent: () => {
            generated += 1;
            return Effect.succeed({ title: "Generated title", body: "Generated body" });
          },
        },
      });
      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "create_pr",
        prTitle: "My own title",
      });

      expect(result.pr.status).toBe("created");
      expect(generated).toBe(1);
      const create = ghCalls.find((call) => call.startsWith("pr create "));
      expect(create).toContain("--title My own title");
      expect(create).not.toContain("--draft");
      expect(createdPrBodies).toEqual(["Generated body"]);
    }),
  );

  it.effect("creates a PR from committed work and leaves local changes out when asked", () =>
    Effect.gen(function* () {
      const repoDir = yield* pushedFeatureBranch("feature-dirty-pr");
      fs.writeFileSync(path.join(repoDir, "changes.txt"), "local edit\n");
      const { manager, ghCalls } = yield* makeManager({
        ghScenario: { prListSequence: ["[]", createdPrList("feature-dirty-pr")] },
      });

      const refused = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "create_pr",
      }).pipe(Effect.flip);
      expect(refused.message).toContain("Commit local changes before creating a PR.");

      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "create_pr",
        allowDirtyWorkingTree: true,
      });
      expect(result.commit.status).toBe("skipped_not_requested");
      expect(result.pr.status).toBe("created");
      expect(ghCalls.some((call) => call.startsWith("pr create "))).toBe(true);
      expect(fs.readFileSync(path.join(repoDir, "changes.txt"), "utf8")).toBe("local edit\n");
      const status = yield* runGit(repoDir, ["status", "--porcelain"]);
      expect(status.stdout).toContain("changes.txt");
    }),
  );

  it.effect(
    "creates a new PR instead of reusing an unrelated fork PR with the same head branch",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        yield* runGit(repoDir, ["checkout", "-b", "feature/no-fork-match"]);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        fs.writeFileSync(path.join(repoDir, "changes.txt"), "change\n");
        yield* runGit(repoDir, ["add", "changes.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Feature commit"]);
        yield* runGit(repoDir, ["push", "-u", "origin", "feature/no-fork-match"]);

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            prListSequence: [
              JSON.stringify([
                {
                  number: 1661,
                  title: "Fork PR with same branch name",
                  url: "https://github.com/pingdotgg/ryco/pull/1661",
                  baseRefName: "main",
                  headRefName: "feature/no-fork-match",
                  state: "OPEN",
                  isCrossRepository: true,
                  headRepository: {
                    nameWithOwner: "lnieuwenhuis/ryco",
                  },
                  headRepositoryOwner: {
                    login: "lnieuwenhuis",
                  },
                },
              ]),
              JSON.stringify([
                {
                  number: 188,
                  title: "Add stacked git actions",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/188",
                  baseRefName: "main",
                  headRefName: "feature/no-fork-match",
                  state: "OPEN",
                  isCrossRepository: false,
                },
              ]),
            ],
          },
        });
        const result = yield* runStackedAction(manager, {
          cwd: repoDir,
          action: "commit_push_pr",
        });

        expect(result.pr.status).toBe("created");
        expect(result.pr.number).toBe(188);
        expect(result.toast).toEqual({
          title: "Created PR #188",
          description: "Add stacked git actions",
          cta: {
            kind: "open_pr",
            label: "View PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/188",
          },
        });
        expect(
          ghCalls.some((call) =>
            call.includes("pr create --base main --head feature/no-fork-match"),
          ),
        ).toBe(true);
      }),
  );

  it.effect("creates cross-repo PRs with the fork owner selector and default base branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "statemachine"]);
      fs.writeFileSync(path.join(repoDir, "changes.txt"), "change\n");
      yield* runGit(repoDir, ["add", "changes.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Feature commit"]);
      yield* runGit(repoDir, ["push", "-u", "fork-seed", "statemachine"]);
      yield* runGit(repoDir, ["checkout", "-b", "ryco/pr-91/statemachine"]);
      yield* runGit(repoDir, ["branch", "--set-upstream-to", "fork-seed/statemachine"]);
      yield* runGit(repoDir, [
        "config",
        "remote.fork-seed.url",
        "git@github.com:octocat/codething-mvp.git",
      ]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequenceByHeadSelector: {
            "octocat:statemachine": [
              JSON.stringify([]),
              JSON.stringify([
                {
                  number: 188,
                  title: "Add stacked git actions",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/188",
                  baseRefName: "main",
                  headRefName: "statemachine",
                  state: "OPEN",
                  isCrossRepository: true,
                  headRepository: {
                    nameWithOwner: "octocat/codething-mvp",
                  },
                  headRepositoryOwner: {
                    login: "octocat",
                  },
                },
              ]),
            ],
            "fork-seed:statemachine": [JSON.stringify([])],
            statemachine: [JSON.stringify([])],
          },
        },
      });

      const result = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push_pr",
      });

      expect(result.pr.status).toBe("created");
      expect(result.pr.number).toBe(188);
      expect(
        ghCalls.some((call) => call.includes("pr create --base main --head octocat:statemachine")),
      ).toBe(true);
      expect(
        ghCalls.some((call) =>
          call.includes("pr create --base statemachine --head octocat:statemachine"),
        ),
      ).toBe(false);
    }),
  );

  it.effect("rejects push/pr actions from detached HEAD", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "--detach", "HEAD"]);

      const { manager } = yield* makeManager();
      const errorMessage = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push",
      }).pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );
      expect(errorMessage).toContain("detached HEAD");
    }),
  );

  it.effect("surfaces missing gh binary errors", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/gh-missing"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/gh-missing"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          failWith: new GitHubCliError({
            operation: "execute",
            detail: "GitHub CLI (`gh`) is required but not available on PATH.",
          }),
        },
      });

      const errorMessage = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push_pr",
      }).pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );
      expect(errorMessage).toContain("GitHub CLI (`gh`) is required");
    }),
  );

  it.effect("surfaces gh auth errors with guidance", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/gh-auth"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/gh-auth"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          failWith: new GitHubCliError({
            operation: "execute",
            detail: "GitHub CLI is not authenticated. Run `gh auth login` and retry.",
          }),
        },
      });

      const errorMessage = yield* runStackedAction(manager, {
        cwd: repoDir,
        action: "commit_push_pr",
      }).pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );
      expect(errorMessage).toContain("gh auth login");
    }),
  );

  it.effect("resolves pull requests from #number references", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 42,
            title: "Resolve PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/42",
            baseRefName: "main",
            headRefName: "feature/resolve-pr",
            state: "open",
          },
        },
      });

      const result = yield* resolvePullRequest(manager, {
        cwd: repoDir,
        reference: "#42",
      });

      expect(result.pullRequest).toEqual({
        number: 42,
        title: "Resolve PR",
        url: "https://github.com/pingdotgg/codething-mvp/pull/42",
        baseBranch: "main",
        headBranch: "feature/resolve-pr",
        state: "open",
      });
      expect(ghCalls.some((call) => call.startsWith("pr view 42 "))).toBe(true);
    }),
  );

  it.effect("prepares pull request threads in local mode by checking out the PR branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-local"]);
      fs.writeFileSync(path.join(repoDir, "local.txt"), "local\n");
      yield* runGit(repoDir, ["add", "local.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Local PR branch"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 64,
            title: "Local PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/64",
            baseRefName: "main",
            headRefName: "feature/pr-local",
            state: "open",
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "#64",
        mode: "local",
      });

      expect(result.branch).toBe("feature/pr-local");
      expect(result.worktreePath).toBeNull();
      const branch = (yield* runGit(repoDir, ["branch", "--show-current"])).stdout.trim();
      expect(branch).toBe("feature/pr-local");
      expect(ghCalls).toContain("pr checkout 64 --force");
    }),
  );

  it.effect(
    "restores same-repository upstream tracking after local PR checkout without a remote ref",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["checkout", "-b", "feature/pr-local-upstream"]);
        fs.writeFileSync(path.join(repoDir, "upstream.txt"), "upstream\n");
        yield* runGit(repoDir, ["add", "upstream.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Local upstream PR branch"]);
        yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-local-upstream"]);
        yield* runGit(repoDir, ["checkout", "main"]);
        yield* runGit(repoDir, ["branch", "-D", "feature/pr-local-upstream"]);
        yield* runGit(repoDir, [
          "update-ref",
          "-d",
          "refs/remotes/origin/feature/pr-local-upstream",
        ]);

        const { manager } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number: 65,
              title: "Local upstream PR",
              url: "https://github.com/pingdotgg/codething-mvp/pull/65",
              baseRefName: "main",
              headRefName: "feature/pr-local-upstream",
              state: "open",
              isCrossRepository: false,
              headRepositoryNameWithOwner: "pingdotgg/codething-mvp",
              headRepositoryOwnerLogin: "pingdotgg",
            },
            repositoryCloneUrls: {
              "pingdotgg/codething-mvp": {
                url: remoteDir,
                sshUrl: remoteDir,
              },
            },
          },
        });

        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "65",
          mode: "local",
        });

        expect(result.worktreePath).toBeNull();
        expect(result.branch).toBe("feature/pr-local-upstream");
        expect(
          (yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim(),
        ).toBe("origin/feature/pr-local-upstream");
      }),
  );

  it.effect(
    "restores same-repository upstream tracking when provider omits head repository metadata",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["checkout", "-b", "feature/pr-local-no-head-repo"]);
        fs.writeFileSync(path.join(repoDir, "no-head-repo.txt"), "upstream\n");
        yield* runGit(repoDir, ["add", "no-head-repo.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Local PR branch without repo metadata"]);
        yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-local-no-head-repo"]);
        yield* runGit(repoDir, ["checkout", "main"]);
        yield* runGit(repoDir, ["branch", "-D", "feature/pr-local-no-head-repo"]);
        yield* runGit(repoDir, [
          "update-ref",
          "-d",
          "refs/remotes/origin/feature/pr-local-no-head-repo",
        ]);

        const { manager } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number: 66,
              title: "Local upstream PR without repo metadata",
              url: "https://github.com/pingdotgg/codething-mvp/pull/66",
              baseRefName: "main",
              headRefName: "feature/pr-local-no-head-repo",
              state: "open",
            },
          },
        });

        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "66",
          mode: "local",
        });

        expect(result.worktreePath).toBeNull();
        expect(result.branch).toBe("feature/pr-local-no-head-repo");
        expect(
          (yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim(),
        ).toBe("origin/feature/pr-local-no-head-repo");
      }),
  );

  it.effect("prepares pull request threads in worktree mode on the PR head branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-worktree"]);
      fs.writeFileSync(path.join(repoDir, "worktree.txt"), "worktree\n");
      yield* runGit(repoDir, ["add", "worktree.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "PR worktree branch"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-worktree"]);
      yield* runGit(repoDir, ["push", "origin", "HEAD:refs/pull/77/head"]);
      yield* runGit(repoDir, ["checkout", "main"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 77,
            title: "Worktree PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/77",
            baseRefName: "main",
            headRefName: "feature/pr-worktree",
            state: "open",
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "77",
        mode: "worktree",
      });

      expect(result.branch).toBe("feature/pr-worktree");
      expect(result.worktreePath).not.toBeNull();
      expect(fs.existsSync(result.worktreePath as string)).toBe(true);
      const worktreeBranch = (yield* runGit(result.worktreePath as string, [
        "branch",
        "--show-current",
      ])).stdout.trim();
      expect(worktreeBranch).toBe("feature/pr-worktree");
    }),
  );

  for (const headRepositoryMetadata of [true, false]) {
    const variant = headRepositoryMetadata
      ? "from the head repository"
      : "from the pull request ref";

    it.effect(`keeps unpushed commits on the local PR head branch (${variant})`, () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["checkout", "-b", "feature/pr-unpushed"]);
        fs.writeFileSync(path.join(repoDir, "pushed.txt"), "pushed\n");
        yield* runGit(repoDir, ["add", "pushed.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Pushed PR commit"]);
        yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-unpushed"]);
        yield* runGit(repoDir, ["push", "origin", "HEAD:refs/pull/88/head"]);
        // Kept working after opening the pull request, then left the branch.
        fs.writeFileSync(path.join(repoDir, "unpushed.txt"), "unpushed\n");
        yield* runGit(repoDir, ["add", "unpushed.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Unpushed local commit"]);
        const localHead = (yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        yield* runGit(repoDir, ["checkout", "main"]);

        const { manager } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number: 88,
              title: "Unpushed PR",
              url: "https://github.com/pingdotgg/codething-mvp/pull/88",
              baseRefName: "main",
              headRefName: "feature/pr-unpushed",
              state: "open",
              ...(headRepositoryMetadata
                ? {
                    isCrossRepository: false,
                    headRepositoryNameWithOwner: "pingdotgg/codething-mvp",
                    headRepositoryOwnerLogin: "pingdotgg",
                  }
                : {}),
            },
            ...(headRepositoryMetadata
              ? {
                  repositoryCloneUrls: {
                    "pingdotgg/codething-mvp": { url: remoteDir, sshUrl: remoteDir },
                  },
                }
              : {}),
          },
        });

        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "88",
          mode: "worktree",
        });

        expect(result.branch).toBe("feature/pr-unpushed");
        expect(
          (yield* runGit(repoDir, ["rev-parse", "refs/heads/feature/pr-unpushed"])).stdout.trim(),
        ).toBe(localHead);
        expect(
          (yield* runGit(result.worktreePath as string, ["rev-parse", "HEAD"])).stdout.trim(),
        ).toBe(localHead);
      }),
    );

    it.effect(`fast-forwards a local PR head branch that is behind (${variant})`, () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["checkout", "-b", "feature/pr-behind"]);
        fs.writeFileSync(path.join(repoDir, "first.txt"), "first\n");
        yield* runGit(repoDir, ["add", "first.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "First PR commit"]);
        const staleHead = (yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        fs.writeFileSync(path.join(repoDir, "second.txt"), "second\n");
        yield* runGit(repoDir, ["add", "second.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Second PR commit"]);
        const remoteHead = (yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-behind"]);
        yield* runGit(repoDir, ["push", "origin", "HEAD:refs/pull/89/head"]);
        yield* runGit(repoDir, ["checkout", "main"]);
        yield* runGit(repoDir, ["branch", "--force", "feature/pr-behind", staleHead]);

        const { manager } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number: 89,
              title: "Behind PR",
              url: "https://github.com/pingdotgg/codething-mvp/pull/89",
              baseRefName: "main",
              headRefName: "feature/pr-behind",
              state: "open",
              ...(headRepositoryMetadata
                ? {
                    isCrossRepository: false,
                    headRepositoryNameWithOwner: "pingdotgg/codething-mvp",
                    headRepositoryOwnerLogin: "pingdotgg",
                  }
                : {}),
            },
            ...(headRepositoryMetadata
              ? {
                  repositoryCloneUrls: {
                    "pingdotgg/codething-mvp": { url: remoteDir, sshUrl: remoteDir },
                  },
                }
              : {}),
          },
        });

        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "89",
          mode: "worktree",
        });

        expect(
          (yield* runGit(result.worktreePath as string, ["rev-parse", "HEAD"])).stdout.trim(),
        ).toBe(remoteHead);
      }),
    );

    for (const localCommit of [false, true]) {
      it.effect(
        localCommit
          ? `keeps a local commit after the PR head was force-pushed (${variant})`
          : `opens a force-pushed PR head over a local branch with no commits of its own (${variant})`,
        () =>
          Effect.gen(function* () {
            const repoDir = yield* makeTempDir("ryco-git-manager-");
            yield* initRepo(repoDir);
            const remoteDir = yield* createBareRemote();
            yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
            yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
            yield* runGit(repoDir, ["checkout", "-b", "feature/pr-rewritten"]);
            fs.writeFileSync(path.join(repoDir, "first.txt"), "first\n");
            yield* runGit(repoDir, ["add", "first.txt"]);
            yield* runGit(repoDir, ["commit", "-m", "First version"]);
            yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-rewritten"]);
            yield* runGit(repoDir, ["push", "origin", "HEAD:refs/pull/90/head"]);
            yield* runGit(repoDir, ["checkout", "main"]);

            const { manager } = yield* makeManager({
              ghScenario: {
                pullRequest: {
                  number: 90,
                  title: "Rewritten PR",
                  url: "https://github.com/pingdotgg/codething-mvp/pull/90",
                  baseRefName: "main",
                  headRefName: "feature/pr-rewritten",
                  state: "open",
                  ...(headRepositoryMetadata
                    ? {
                        isCrossRepository: false,
                        headRepositoryNameWithOwner: "pingdotgg/codething-mvp",
                        headRepositoryOwnerLogin: "pingdotgg",
                      }
                    : {}),
                },
                ...(headRepositoryMetadata
                  ? {
                      repositoryCloneUrls: {
                        "pingdotgg/codething-mvp": { url: remoteDir, sshUrl: remoteDir },
                      },
                    }
                  : {}),
              },
            });
            const open = preparePullRequestThread(manager, {
              cwd: repoDir,
              reference: "90",
              mode: "worktree",
            });

            // Opened once, then the worktree was removed; the branch stays.
            const first = yield* open;
            if (localCommit) {
              fs.writeFileSync(path.join(first.worktreePath as string, "mine.txt"), "mine\n");
              yield* runGit(first.worktreePath as string, ["add", "mine.txt"]);
              yield* runGit(first.worktreePath as string, ["commit", "-m", "Local commit"]);
            }
            const localHead = (yield* runGit(repoDir, [
              "rev-parse",
              "refs/heads/feature/pr-rewritten",
            ])).stdout.trim();
            yield* runGit(repoDir, ["worktree", "remove", "--force", first.worktreePath as string]);

            // The author rebases the pull request and force-pushes it.
            const authorDir = yield* makeTempDir("ryco-git-manager-author-");
            yield* runGit(authorDir, ["clone", "--branch", "feature/pr-rewritten", remoteDir, "."]);
            yield* configureTestGitCommitIdentity(authorDir, runGit);
            fs.writeFileSync(path.join(authorDir, "first.txt"), "rewritten\n");
            yield* runGit(authorDir, ["commit", "--amend", "-am", "Rewritten version"]);
            const rewrittenHead = (yield* runGit(authorDir, ["rev-parse", "HEAD"])).stdout.trim();
            yield* runGit(authorDir, ["push", "--force", "origin", "HEAD:feature/pr-rewritten"]);
            yield* runGit(authorDir, ["push", "--force", "origin", "HEAD:refs/pull/90/head"]);

            const second = yield* open;

            const expectedHead = localCommit ? localHead : rewrittenHead;
            expect(
              (yield* runGit(repoDir, [
                "rev-parse",
                "refs/heads/feature/pr-rewritten",
              ])).stdout.trim(),
            ).toBe(expectedHead);
            expect(
              (yield* runGit(second.worktreePath as string, ["rev-parse", "HEAD"])).stdout.trim(),
            ).toBe(expectedHead);
          }),
      );
    }
  }

  it.effect("launches setup only when creating a new PR worktree", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-worktree-setup"]);
      fs.writeFileSync(path.join(repoDir, "setup.txt"), "setup\n");
      yield* runGit(repoDir, ["add", "setup.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "PR worktree setup branch"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-worktree-setup"]);
      yield* runGit(repoDir, ["push", "origin", "HEAD:refs/pull/177/head"]);
      yield* runGit(repoDir, ["checkout", "main"]);

      const setupCalls: ProjectSetupScriptRunnerInput[] = [];
      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 177,
            title: "Worktree setup PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/177",
            baseRefName: "main",
            headRefName: "feature/pr-worktree-setup",
            state: "open",
          },
        },
        setupScriptRunner: {
          runForThread: (setupInput) =>
            Effect.sync(() => {
              setupCalls.push(setupInput);
              return { status: "no-script" as const };
            }),
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "177",
        mode: "worktree",
        threadId: asThreadId("thread-pr-setup"),
        worktreesDir: path.join(repoDir, ".ryco", "worktrees"),
      });

      expect(result.worktreePath).not.toBeNull();
      expect(path.dirname(result.worktreePath!)).toBe(
        fs.realpathSync(path.join(repoDir, ".ryco", "worktrees")),
      );
      expect(path.basename(result.worktreePath!)).toMatch(/^[a-f0-9]{4}_worktree-setup-pr$/);
      expect(setupCalls).toHaveLength(1);
      expect(setupCalls[0]).toEqual({
        threadId: "thread-pr-setup",
        projectCwd: repoDir,
        worktreePath: result.worktreePath as string,
      });
    }),
  );

  it.effect("preserves fork upstream tracking when preparing a worktree PR thread", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-fork"]);
      fs.writeFileSync(path.join(repoDir, "fork.txt"), "fork\n");
      yield* runGit(repoDir, ["add", "fork.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Fork PR branch"]);
      yield* runGit(repoDir, ["push", "-u", "fork-seed", "feature/pr-fork"]);
      yield* runGit(repoDir, ["checkout", "main"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 81,
            title: "Fork PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/81",
            baseRefName: "main",
            headRefName: "feature/pr-fork",
            state: "open",
            isCrossRepository: true,
            headRepositoryNameWithOwner: "octocat/codething-mvp",
            headRepositoryOwnerLogin: "octocat",
          },
          repositoryCloneUrls: {
            "octocat/codething-mvp": {
              url: forkDir,
              sshUrl: forkDir,
            },
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "81",
        mode: "worktree",
      });

      expect(result.worktreePath).not.toBeNull();
      const upstreamRef = (yield* runGit(result.worktreePath as string, [
        "rev-parse",
        "--abbrev-ref",
        "@{upstream}",
      ])).stdout.trim();
      expect(upstreamRef).toBe("fork-seed/feature/pr-fork");
      expect(upstreamRef.startsWith("origin/")).toBe(false);
      expect(
        (yield* runGit(result.worktreePath as string, [
          "config",
          "--get",
          "remote.fork-seed.url",
        ])).stdout.trim(),
      ).toBe(forkDir);
    }),
  );

  it.effect("preserves fork upstream tracking when preparing a local PR thread", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-local-fork"]);
      fs.writeFileSync(path.join(repoDir, "local-fork.txt"), "local fork\n");
      yield* runGit(repoDir, ["add", "local-fork.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Local fork PR branch"]);
      yield* runGit(repoDir, ["push", "-u", "fork-seed", "feature/pr-local-fork"]);
      yield* runGit(repoDir, ["checkout", "main"]);
      yield* runGit(repoDir, ["branch", "-D", "feature/pr-local-fork"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 82,
            title: "Local Fork PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/82",
            baseRefName: "main",
            headRefName: "feature/pr-local-fork",
            state: "open",
            isCrossRepository: true,
            headRepositoryNameWithOwner: "octocat/codething-mvp",
            headRepositoryOwnerLogin: "octocat",
          },
          repositoryCloneUrls: {
            "octocat/codething-mvp": {
              url: forkDir,
              sshUrl: forkDir,
            },
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "82",
        mode: "local",
      });

      expect(result.worktreePath).toBeNull();
      expect(result.branch).toBe("feature/pr-local-fork");
      expect(
        (yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim(),
      ).toBe("fork-seed/feature/pr-local-fork");
    }),
  );

  it.effect("derives fork repository identity from PR URL when GitHub omits nameWithOwner", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "binbandit-seed", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "fix/git-action-default-without-origin"]);
      fs.writeFileSync(path.join(repoDir, "derived-fork.txt"), "derived fork\n");
      yield* runGit(repoDir, ["add", "derived-fork.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Derived fork PR branch"]);
      yield* runGit(repoDir, [
        "push",
        "-u",
        "binbandit-seed",
        "fix/git-action-default-without-origin",
      ]);
      yield* runGit(repoDir, ["checkout", "main"]);
      yield* runGit(repoDir, ["branch", "-D", "fix/git-action-default-without-origin"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 642,
            title: "fix: use commit as the default git action without origin",
            url: "https://github.com/pingdotgg/ryco/pull/642",
            baseRefName: "main",
            headRefName: "fix/git-action-default-without-origin",
            state: "open",
            isCrossRepository: true,
            headRepositoryOwnerLogin: "binbandit",
          },
          repositoryCloneUrls: {
            "binbandit/ryco": {
              url: forkDir,
              sshUrl: forkDir,
            },
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "642",
        mode: "local",
      });

      expect(result.branch).toBe("fix/git-action-default-without-origin");
      expect(result.worktreePath).toBeNull();
      expect(
        (yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim(),
      ).toBe("binbandit-seed/fix/git-action-default-without-origin");
    }),
  );

  it.effect("reuses an existing dedicated worktree for the PR head branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-existing-worktree"]);
      fs.writeFileSync(path.join(repoDir, "existing.txt"), "existing\n");
      yield* runGit(repoDir, ["add", "existing.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Existing worktree branch"]);
      yield* runGit(repoDir, ["checkout", "main"]);
      const worktreePath = path.join(repoDir, "..", `pr-existing-${Date.now()}`);
      yield* runGit(repoDir, ["worktree", "add", worktreePath, "feature/pr-existing-worktree"]);

      const setupCalls: ProjectSetupScriptRunnerInput[] = [];
      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 78,
            title: "Existing worktree PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/78",
            baseRefName: "main",
            headRefName: "feature/pr-existing-worktree",
            state: "open",
          },
        },
        setupScriptRunner: {
          runForThread: (setupInput) =>
            Effect.sync(() => {
              setupCalls.push(setupInput);
              return { status: "no-script" as const };
            }),
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "78",
        mode: "worktree",
        threadId: asThreadId("thread-pr-existing-worktree"),
      });

      expect(result.worktreePath && fs.realpathSync.native(result.worktreePath)).toBe(
        fs.realpathSync.native(worktreePath),
      );
      expect(result.branch).toBe("feature/pr-existing-worktree");
      expect(setupCalls).toHaveLength(0);
    }),
  );

  it.effect(
    "does not block fork PR worktree prep when the fork head branch collides with root main",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
        yield* runGit(repoDir, ["checkout", "-b", "fork-main-source"]);
        fs.writeFileSync(path.join(repoDir, "fork-main.txt"), "fork main\n");
        yield* runGit(repoDir, ["add", "fork-main.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Fork main branch"]);
        yield* runGit(repoDir, ["push", "-u", "fork-seed", "fork-main-source:main"]);
        yield* runGit(repoDir, ["checkout", "main"]);
        const mainBefore = (yield* runGit(repoDir, ["rev-parse", "main"])).stdout.trim();

        const { manager } = yield* makeManager({
          worktreeBranchPrefix: "team/tasks",
          ghScenario: {
            pullRequest: {
              number: 91,
              title: "Fork main PR",
              url: "https://github.com/pingdotgg/codething-mvp/pull/91",
              baseRefName: "main",
              headRefName: "main",
              state: "open",
              isCrossRepository: true,
              headRepositoryNameWithOwner: "octocat/codething-mvp",
              headRepositoryOwnerLogin: "octocat",
            },
            repositoryCloneUrls: {
              "octocat/codething-mvp": {
                url: forkDir,
                sshUrl: forkDir,
              },
            },
          },
        });

        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "91",
          mode: "worktree",
        });

        expect(result.branch).toBe("team/tasks/pr-91/main");
        expect(result.worktreePath).not.toBeNull();
        // A later settings change must retain an existing legacy Ryco PR checkout.
        yield* runGit(result.worktreePath as string, ["branch", "-m", "ryco/pr-91/main"]);
        const reused = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "91",
          mode: "worktree",
        });
        expect(reused.branch).toBe("ryco/pr-91/main");
        expect(fs.realpathSync(reused.worktreePath!)).toBe(fs.realpathSync(result.worktreePath!));
        expect((yield* runGit(repoDir, ["branch", "--show-current"])).stdout.trim()).toBe("main");
        expect((yield* runGit(repoDir, ["rev-parse", "main"])).stdout.trim()).toBe(mainBefore);
        expect(
          (yield* runGit(result.worktreePath as string, [
            "branch",
            "--show-current",
          ])).stdout.trim(),
        ).toBe("ryco/pr-91/main");
      }),
  );

  it.effect("reuses long legacy fork worktree branches after prefix changes", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const headBranch = `feature/${"a".repeat(56)}`;
      const legacyBranch = `ryco/pr-93/${headBranch}`;
      const worktreePath = path.join(repoDir, "long-legacy-worktree");
      yield* runGit(repoDir, ["worktree", "add", "-b", legacyBranch, worktreePath, "main"]);
      const { manager } = yield* makeManager({
        worktreeBranchPrefix: "team/tasks",
        ghScenario: {
          pullRequest: {
            number: 93,
            title: "Long legacy fork PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/93",
            baseRefName: "main",
            headRefName: headBranch,
            state: "open",
            isCrossRepository: true,
            headRepositoryNameWithOwner: "octocat/codething-mvp",
            headRepositoryOwnerLogin: "octocat",
          },
        },
      });
      const reused = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "93",
        mode: "worktree",
        // Future storage being unavailable must not revoke a registered checkout.
        worktreesDir: "/unavailable-root-for-new-worktrees",
      });
      expect(reused.branch).toBe(legacyBranch);
      expect(fs.realpathSync(reused.worktreePath!)).toBe(fs.realpathSync(worktreePath));
    }),
  );

  it.effect(
    "does not overwrite an existing local main branch when preparing a fork PR worktree",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("ryco-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
        yield* runGit(repoDir, ["checkout", "-b", "fork-main-source"]);
        fs.writeFileSync(path.join(repoDir, "fork-main-second.txt"), "fork main second\n");
        yield* runGit(repoDir, ["add", "fork-main-second.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Fork main second branch"]);
        yield* runGit(repoDir, ["push", "-u", "fork-seed", "fork-main-source:main"]);
        yield* runGit(repoDir, ["checkout", "main"]);
        const localMainBefore = (yield* runGit(repoDir, ["rev-parse", "main"])).stdout.trim();
        yield* runGit(repoDir, ["checkout", "-b", "feature/root-branch"]);

        const { manager } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number: 92,
              title: "Fork main overwrite PR",
              url: "https://github.com/pingdotgg/codething-mvp/pull/92",
              baseRefName: "main",
              headRefName: "main",
              state: "open",
              isCrossRepository: true,
              headRepositoryNameWithOwner: "octocat/codething-mvp",
              headRepositoryOwnerLogin: "octocat",
            },
            repositoryCloneUrls: {
              "octocat/codething-mvp": {
                url: forkDir,
                sshUrl: forkDir,
              },
            },
          },
        });

        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "92",
          mode: "worktree",
        });

        expect(result.branch).toBe("ryco/pr-92/main");
        expect((yield* runGit(repoDir, ["rev-parse", "main"])).stdout.trim()).toBe(localMainBefore);
        expect(
          (yield* runGit(result.worktreePath as string, [
            "rev-parse",
            "--abbrev-ref",
            "@{upstream}",
          ])).stdout.trim(),
        ).toBe("fork-seed/main");
      }),
  );

  it.effect("reuses an existing PR worktree and restores fork upstream tracking", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-reused-fork"]);
      fs.writeFileSync(path.join(repoDir, "reused-fork.txt"), "reused fork\n");
      yield* runGit(repoDir, ["add", "reused-fork.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Reused fork PR branch"]);
      yield* runGit(repoDir, ["push", "-u", "fork-seed", "feature/pr-reused-fork"]);
      yield* runGit(repoDir, ["checkout", "main"]);
      const worktreePath = path.join(repoDir, "..", `pr-reused-fork-${Date.now()}`);
      yield* runGit(repoDir, ["worktree", "add", worktreePath, "feature/pr-reused-fork"]);
      yield* runGit(worktreePath, ["branch", "--unset-upstream"], true);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 83,
            title: "Reused Fork PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/83",
            baseRefName: "main",
            headRefName: "feature/pr-reused-fork",
            state: "open",
            isCrossRepository: true,
            headRepositoryNameWithOwner: "octocat/codething-mvp",
            headRepositoryOwnerLogin: "octocat",
          },
          repositoryCloneUrls: {
            "octocat/codething-mvp": {
              url: forkDir,
              sshUrl: forkDir,
            },
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "83",
        mode: "worktree",
      });

      expect(result.worktreePath && fs.realpathSync.native(result.worktreePath)).toBe(
        fs.realpathSync.native(worktreePath),
      );
      expect(
        (yield* runGit(worktreePath, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim(),
      ).toBe("fork-seed/feature/pr-reused-fork");
    }),
  );

  it.effect("does not fail PR worktree prep when setup terminal startup fails", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-setup-failure"]);
      fs.writeFileSync(path.join(repoDir, "setup-failure.txt"), "setup failure\n");
      yield* runGit(repoDir, ["add", "setup-failure.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "PR setup failure branch"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-setup-failure"]);
      yield* runGit(repoDir, ["push", "origin", "HEAD:refs/pull/184/head"]);
      yield* runGit(repoDir, ["checkout", "main"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 184,
            title: "Setup failure PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/184",
            baseRefName: "main",
            headRefName: "feature/pr-setup-failure",
            state: "open",
          },
        },
        setupScriptRunner: {
          runForThread: () => Effect.fail(new Error("terminal start failed")),
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "184",
        mode: "worktree",
        threadId: asThreadId("thread-pr-setup-failure"),
      });

      expect(result.branch).toBe("feature/pr-setup-failure");
      expect(result.worktreePath).not.toBeNull();
      expect(fs.existsSync(result.worktreePath as string)).toBe(true);
    }),
  );

  it.effect("rejects worktree prep when the PR head branch is checked out in the main repo", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-root-only"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 79,
            title: "Root-only PR",
            url: "https://github.com/pingdotgg/codething-mvp/pull/79",
            baseRefName: "main",
            headRefName: "feature/pr-root-only",
            state: "open",
          },
        },
      });

      const errorMessage = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "79",
        mode: "worktree",
      }).pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );

      expect(errorMessage).toContain("already checked out in the main repo");
    }),
  );

  it.effect("emits ordered progress events for commit hooks", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      fs.writeFileSync(path.join(repoDir, "hooked.txt"), "hooked\n");
      fs.writeFileSync(
        path.join(repoDir, ".git", "hooks", "pre-commit"),
        '#!/bin/sh\necho "hook: start" >&2\nsleep 1\necho "hook: end" >&2\n',
        { mode: 0o755 },
      );

      const { manager } = yield* makeManager();
      const events: GitActionProgressEvent[] = [];

      const result = yield* runStackedAction(
        manager,
        {
          cwd: repoDir,
          action: "commit",
        },
        {
          actionId: "action-1",
          progressReporter: {
            publish: (event) =>
              Effect.sync(() => {
                events.push(event);
              }),
          },
        },
      );

      expect(result.commit.status).toBe("created");
      expect(events.map((event) => event.kind)).toContain("action_started");
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "phase_started",
            phase: "commit",
          }),
          expect.objectContaining({
            kind: "hook_started",
            hookName: "pre-commit",
          }),
          expect.objectContaining({
            kind: "hook_output",
            text: "hook: start",
          }),
          expect.objectContaining({
            kind: "hook_output",
            text: "hook: end",
          }),
          expect.objectContaining({
            kind: "hook_finished",
            hookName: "pre-commit",
          }),
          expect.objectContaining({
            kind: "action_finished",
          }),
        ]),
      );
    }),
  );

  it.effect("emits action_failed when a commit hook rejects", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      fs.writeFileSync(path.join(repoDir, "hook-failure.txt"), "broken\n");
      fs.writeFileSync(
        path.join(repoDir, ".git", "hooks", "pre-commit"),
        '#!/bin/sh\necho "hook: fail" >&2\nexit 1\n',
        { mode: 0o755 },
      );

      const { manager } = yield* makeManager();
      const events: GitActionProgressEvent[] = [];

      const errorMessage = yield* runStackedAction(
        manager,
        {
          cwd: repoDir,
          action: "commit",
        },
        {
          actionId: "action-2",
          progressReporter: {
            publish: (event) =>
              Effect.sync(() => {
                events.push(event);
              }),
          },
        },
      ).pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );

      expect(errorMessage).toContain("hook: fail");
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "hook_started",
            hookName: "pre-commit",
          }),
          expect.objectContaining({
            kind: "action_failed",
            phase: "commit",
          }),
        ]),
      );
    }),
  );

  it.effect("create_pr emits only the PR phase when the branch is already pushed", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("ryco-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-only-follow-up"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      fs.writeFileSync(path.join(repoDir, "pr-only.txt"), "pr only\n");
      yield* runGit(repoDir, ["add", "pr-only.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "PR only branch"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-only-follow-up"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([]),
            JSON.stringify([
              {
                number: 201,
                title: "PR only branch",
                url: "https://github.com/pingdotgg/codething-mvp/pull/201",
                baseRefName: "main",
                headRefName: "feature/pr-only-follow-up",
                state: "OPEN",
                isCrossRepository: false,
              },
            ]),
          ],
        },
      });
      const events: GitActionProgressEvent[] = [];

      const result = yield* runStackedAction(
        manager,
        {
          cwd: repoDir,
          action: "create_pr",
        },
        {
          actionId: "action-pr-only",
          progressReporter: {
            publish: (event) =>
              Effect.sync(() => {
                events.push(event);
              }),
          },
        },
      );

      expect(result.commit.status).toBe("skipped_not_requested");
      expect(result.push.status).toBe("skipped_not_requested");
      expect(result.pr.status).toBe("created");
      expect(
        events.filter(
          (event): event is Extract<GitActionProgressEvent, { kind: "phase_started" }> =>
            event.kind === "phase_started",
        ),
      ).toEqual([
        expect.objectContaining({
          kind: "phase_started",
          phase: "pr",
          label: "Preparing PR...",
        }),
        expect.objectContaining({
          kind: "phase_started",
          phase: "pr",
          label: "Generating PR content...",
        }),
        expect.objectContaining({
          kind: "phase_started",
          phase: "pr",
          label: "Creating pull request...",
        }),
      ]);
    }),
  );
});
