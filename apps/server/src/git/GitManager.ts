import { allocateWorktreeCheckoutPath } from "../project/worktreeCheckoutPaths.ts";
import { randomUUID } from "node:crypto";

import {
  Array as Arr,
  Cache,
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Order,
  Path,
  Ref,
} from "effect";
import {
  GitActionProgressEvent,
  GitActionProgressPhase,
  GitCommandError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  GitPullRequestRefInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  GitRunStackedActionResult,
  GitStackedAction,
  VcsStatusInput,
  type VcsStatusLocalResult,
  type VcsStatusRemoteResult,
  VcsStatusResult,
  ModelSelection,
  type OrchestrationProjectShell,
  type ServerSettings,
  type ChangeRequestTemplateListInput,
  type ChangeRequestTemplateListResult,
} from "@ryco/contracts";
import {
  parseGitHubRepositoryNameWithOwnerFromRemoteUrl,
  prefixWorktreeBranch,
  mergeGitStatusParts,
  resolveAutoFeatureBranchName,
  sanitizeBranchFragment,
  sanitizeFeatureBranchName,
} from "@ryco/shared/git";
import {
  getChangeRequestTerminologyForKind,
  type ChangeRequestTerminology,
} from "@ryco/shared/sourceControl";

import { GitManagerError } from "@ryco/contracts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import type { TextGenerationPolicy } from "../textGeneration/TextGenerationPolicy.ts";
import type { ChangeRequestTemplates } from "../sourceControl/changeRequestTemplates.ts";
import { ProjectSetupScriptRunner } from "../project/Services/ProjectSetupScriptRunner.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  resolveProjectPreferences,
  resolveProjectPreferenceValue,
} from "../project/projectPreferences.ts";
import { extractBranchNameFromRemoteRef } from "./remoteRefs.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { GitManagerServiceError } from "@ryco/contracts";
import {
  GitVcsDriver,
  type GitPreparedCommitContext,
  type GitStagedIndexGuard,
  type GitStatusDetails,
  type GitWorktreeCreationContext,
} from "../vcs/GitVcsDriver.ts";
import {
  forgePausedUntil,
  SourceControlProviderRegistry,
} from "../sourceControl/SourceControlProviderRegistry.ts";
import type {
  SourceControlProviderContext,
  SourceControlProviderShape,
} from "../sourceControl/SourceControlProvider.ts";
import {
  BRANCH_CHANGE_REQUEST_LIMIT,
  changeRequestHostKey,
  lookupIndexedChangeRequest,
  makePullRequestIndex,
  pullRequestIndexRepositoryKey,
  type PullRequestIndexScope,
} from "../sourceControl/pullRequestIndex.ts";
import { pausedUntilOf } from "../sourceControl/lastGoodWhilePaused.ts";
import {
  makeRepositoryListCache,
  type RepositoryChanges,
} from "../sourceControl/repositoryListCache.ts";
import { inBackgroundProcessLane } from "../processGovernor.ts";
import { makeCheckoutGenerations } from "./checkoutGenerations.ts";
import { RestartSensitiveWork } from "../updates/restartSensitiveWork.ts";
import { readCheckoutHead } from "../vcs/gitCheckoutHead.ts";
import type { ChangeRequest, PullRequestState, SourceControlProviderError } from "@ryco/contracts";

export interface GitActionProgressReporter {
  readonly publish: (event: GitActionProgressEvent) => Effect.Effect<void, never>;
}

export interface GitRunStackedActionOptions {
  readonly actionId?: string;
  readonly progressReporter?: GitActionProgressReporter;
  /**
   * The project the checkout belongs to, resolved by the server from `cwd` (never client
   * input). Read only when the action generates text, for the project's writing style.
   * Absent: the node's writing style applies.
   */
  readonly checkoutProjectId?: Effect.Effect<string | null>;
}

/** Server-only creation snapshot; RPC callers cannot supply settings or project authority. */
export interface GitPreparePullRequestThreadOptions {
  readonly preferencesSnapshot?: {
    readonly settings: ServerSettings;
    readonly project: OrchestrationProjectShell | null;
  };
}

export interface GitManagerShape {
  readonly status: (
    input: VcsStatusInput,
  ) => Effect.Effect<VcsStatusResult, GitManagerServiceError>;
  readonly localStatus: (
    input: VcsStatusInput,
  ) => Effect.Effect<VcsStatusLocalResult, GitManagerServiceError>;
  /**
   * Upstream, ahead / behind and the branch's change request. Read from the
   * current remote-tracking refs; `fetch` first refreshes them (at most once
   * per repository and remote every few seconds, shared across checkouts).
   */
  readonly remoteStatus: (
    input: VcsStatusInput,
    options?: RemoteStatusOptions,
  ) => Effect.Effect<VcsStatusRemoteResult | null, GitManagerServiceError>;
  /**
   * What a branch badge needs (ref, hosting provider, change request) without
   * git status, diffs or a fetch: HEAD is read from disk, remotes from the
   * cached config, the change request from the repository's index.
   */
  readonly refSummary: (cwd: string) => Effect.Effect<VcsRefSummary, GitManagerServiceError>;
  /**
   * Fetches the checkout's upstream remote unless it was fetched recently
   * (shared per repository and remote) and, when a fetch completed, drops the
   * cached remote status so the next read sees the moved refs. Never fails.
   */
  readonly refreshRemoteTrackingRefs: (cwd: string) => Effect.Effect<boolean>;
  /**
   * The repository's lean change request listing (identity, branches, state, draft, author,
   * timestamps; up to 100, newest first) from its index: shared with status and discovery
   * reads, refreshed after a minute or on a remote refresh. Null without a known host.
   */
  readonly indexedChangeRequests: (input: {
    readonly cwd: string;
    readonly scope: PullRequestIndexScope;
    readonly fresh?: boolean;
  }) => Effect.Effect<ReadonlyArray<ChangeRequest> | null, SourceControlProviderError>;
  /**
   * A forge list read for `cwd`'s repository through the short-lived repository list cache
   * (see `repositoryListCache`), dropped with the repository's change request index. Without
   * a known host the read runs uncached.
   */
  readonly cachedRepositoryList: <A, E, R>(input: {
    readonly cwd: string;
    readonly key: string;
    readonly load: Effect.Effect<A, E, R>;
    /** Supersede ordinary reads, joining only a concurrent refresh or an active rate limit. */
    readonly fresh?: boolean;
    /** Shorter lifetime for reads that go stale faster than lists (details). */
    readonly ttlMs?: number;
    /** A finished read older than this is read again (0: an explicit refresh); in-flight ones are joined. */
    readonly maxAgeMs?: number;
    /**
     * Keep the last good value for background readers while the forge is rate limiting
     * (see `lastGoodWhilePaused`): for reads background readers make, not for large ones.
     */
    readonly lastGood?: boolean;
    /**
     * Read through this instead of `load`, told what the repository went through (see
     * `repositoryListCache`): remote refreshes say a fingerprint must be newer than them (a
     * poll's says nothing changed), change request mutations (`invalidateRepositoryLists`)
     * that only a full read will do.
     */
    readonly revalidate?: (
      changes: RepositoryChanges,
      isCurrent: () => boolean,
    ) => Effect.Effect<A, E, R>;
  }) => Effect.Effect<A, E, R>;
  /**
   * A forge read for the involvement list across repositories
   * (`sourceControl.listInvolvedChangeRequests`), cached apart from the repository lists:
   * `host` scope keys it by `cwd`'s host (one search spans every repository there),
   * `repository` scope by `cwd`'s repository. Change request mutations drop both
   * (`invalidateRepositoryLists`); remote refreshes, which fire on every periodic poll, do
   * not. Without a known host the read runs uncached.
   */
  readonly cachedInvolvedList: <A, E, R>(input: {
    readonly cwd: string;
    readonly scope: "host" | "repository";
    readonly key: string;
    readonly load: Effect.Effect<A, E, R>;
    readonly ttlMs: number;
    readonly maxAgeMs?: number;
    /** Lifetime of an entry stored within `ttlMs` of a mutation dropping it (search lag). */
    readonly settleTtlMs?: number;
  }) => Effect.Effect<A, E, R>;
  /**
   * Drops `cwd`'s repository's cached list reads and its host's involvement reads (after a
   * change request mutation).
   */
  readonly invalidateRepositoryLists: (cwd: string) => Effect.Effect<void>;
  /** State and draft flag of the repository's indexed change requests; never asks the forge. */
  readonly indexedPullRequestStates: (
    cwd: string,
  ) => Effect.Effect<ReadonlyMap<number, IndexedPullRequestState>, never>;
  readonly invalidateLocalStatus: (cwd: string) => Effect.Effect<void, never>;
  /** `periodic`: a poll's refresh, which says nothing changed (cached row details may stand). */
  readonly invalidateRemoteStatus: (
    cwd: string,
    options?: { readonly periodic?: boolean },
  ) => Effect.Effect<void, never>;
  readonly invalidateStatus: (cwd: string) => Effect.Effect<void, never>;
  readonly resolvePullRequest: (
    input: GitPullRequestRefInput,
  ) => Effect.Effect<GitResolvePullRequestResult, GitManagerServiceError>;
  readonly preparePullRequestThread: (
    input: GitPreparePullRequestThreadInput & GitWorktreeCreationContext,
    options?: GitPreparePullRequestThreadOptions,
  ) => Effect.Effect<GitPreparePullRequestThreadResult, GitManagerServiceError>;
  readonly runStackedAction: (
    input: GitRunStackedActionInput,
    options?: GitRunStackedActionOptions,
  ) => Effect.Effect<GitRunStackedActionResult, GitManagerServiceError>;
  /**
   * The change request templates of the base branch's tree (the remote's branch, else the
   * local one) on hosts whose layout Ryco reads, and the one a generated description follows.
   * Never fails: none on errors.
   */
  readonly listChangeRequestTemplates: (
    input: ChangeRequestTemplateListInput,
  ) => Effect.Effect<ChangeRequestTemplateListResult>;
}

export interface RemoteStatusOptions {
  readonly fetch?: boolean;
}

export interface VcsRefSummary {
  readonly isRepo: boolean;
  readonly refName: string | null;
  readonly isDefaultRef: boolean;
  readonly hasPrimaryRemote: boolean;
  readonly hasUpstream: boolean;
  readonly sourceControlProvider: VcsStatusLocalResult["sourceControlProvider"] | null;
  readonly pr: VcsStatusRemoteResult["pr"];
  /**
   * `pr` was looked up in a listing served while the forge is rate limiting: it may be stale,
   * so it is no proof for link writes or destructive decisions.
   */
  readonly prServedWhilePaused?: boolean;
}

export interface IndexedPullRequestState {
  readonly state: PullRequestState;
  readonly isDraft: boolean | null;
}

export class GitManager extends Context.Service<GitManager, GitManagerShape>()(
  "ryco/git/GitManager",
) {}

const COMMIT_TIMEOUT_MS = 10 * 60_000;
const MAX_PROGRESS_TEXT_LENGTH = 500;
const SHORT_SHA_LENGTH = 7;
const TOAST_DESCRIPTION_MAX = 72;
const LOCAL_STATUS_RESULT_CACHE_TTL = Duration.seconds(5);
const REMOTE_STATUS_RESULT_CACHE_TTL = Duration.seconds(30);
const STATUS_RESULT_CACHE_CAPACITY = 2_048;
type StripProgressContext<T> = T extends any ? Omit<T, "actionId" | "cwd" | "action"> : never;
type GitActionProgressPayload = StripProgressContext<GitActionProgressEvent>;
type GitActionProgressEmitter = (event: GitActionProgressPayload) => Effect.Effect<void, never>;

function isNotGitRepositoryError(error: GitCommandError): boolean {
  return error.message.toLowerCase().includes("not a git repository");
}

interface OpenPrInfo {
  number: number;
  title: string;
  url: string;
  baseRefName: string;
  headRefName: string;
}

interface PullRequestInfo extends OpenPrInfo, PullRequestHeadRemoteInfo {
  state: "open" | "closed" | "merged";
  updatedAt: Option.Option<DateTime.Utc>;
}

const pullRequestUpdatedAtDescOrder: Order.Order<PullRequestInfo> = Order.mapInput(
  Order.flip(Option.makeOrder(DateTime.Order)),
  (pullRequest) => pullRequest.updatedAt,
);

interface PullRequestIndexTarget {
  readonly repository: string;
  /** `changeRequestHostKey` of the repository's host; null without a host name. */
  readonly host: string | null;
  readonly provider: SourceControlProviderShape;
  readonly context: SourceControlProviderContext;
}

/** A branch's change request, and whether a listing served while paused answered it. */
interface LatestPullRequest {
  readonly match: PullRequestInfo | null;
  readonly servedWhilePaused: boolean;
}

interface ResolvedPullRequest {
  number: number;
  title: string;
  url: string;
  baseBranch: string;
  headBranch: string;
  state: "open" | "closed" | "merged";
}

interface PullRequestHeadRemoteInfo {
  isCrossRepository?: boolean | undefined;
  headRepositoryNameWithOwner?: string | null | undefined;
  headRepositoryOwnerLogin?: string | null | undefined;
}

interface BranchHeadContext {
  localBranch: string;
  headBranch: string;
  headSelectors: ReadonlyArray<string>;
  preferredHeadSelector: string;
  remoteName: string | null;
  headRepositoryNameWithOwner: string | null;
  headRepositoryOwnerLogin: string | null;
  isCrossRepository: boolean;
}

function parseRepositoryNameFromPullRequestUrl(url: string): string | null {
  const trimmed = url.trim();
  const match = /^https:\/\/github\.com\/[^/]+\/([^/]+)\/pull\/\d+(?:\/.*)?$/i.exec(trimmed);
  const repositoryName = match?.[1]?.trim() ?? "";
  return repositoryName.length > 0 ? repositoryName : null;
}

function resolveHeadRepositoryNameWithOwner(
  pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
): string | null {
  const explicitRepository = pullRequest.headRepositoryNameWithOwner?.trim() ?? "";
  if (explicitRepository.length > 0) {
    return explicitRepository;
  }

  if (!pullRequest.isCrossRepository) {
    return null;
  }

  const ownerLogin = pullRequest.headRepositoryOwnerLogin?.trim() ?? "";
  const repositoryName = parseRepositoryNameFromPullRequestUrl(pullRequest.url);
  if (ownerLogin.length === 0 || !repositoryName) {
    return null;
  }

  return `${ownerLogin}/${repositoryName}`;
}

function resolvePullRequestWorktreeLocalBranchName(
  pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
  prefix: string,
): string {
  if (!pullRequest.isCrossRepository) {
    return pullRequest.headBranch;
  }

  const sanitizedHeadBranch = sanitizeBranchFragment(pullRequest.headBranch).trim();
  const suffix = sanitizedHeadBranch.length > 0 ? sanitizedHeadBranch : "head";
  return prefixWorktreeBranch(`pr-${pullRequest.number}/${suffix}`, prefix);
}

function parseRepositoryOwnerLogin(nameWithOwner: string | null): string | null {
  const trimmed = nameWithOwner?.trim() ?? "";
  if (trimmed.length === 0) {
    return null;
  }
  const [ownerLogin] = trimmed.split("/");
  const normalizedOwnerLogin = ownerLogin?.trim() ?? "";
  return normalizedOwnerLogin.length > 0 ? normalizedOwnerLogin : null;
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeOptionalRepositoryNameWithOwner(value: string | null | undefined): string | null {
  const normalized = normalizeOptionalString(value);
  return normalized ? normalized.toLowerCase() : null;
}

function normalizeOptionalOwnerLogin(value: string | null | undefined): string | null {
  const normalized = normalizeOptionalString(value);
  return normalized ? normalized.toLowerCase() : null;
}

function resolvePullRequestHeadRepositoryNameWithOwner(
  pr: PullRequestHeadRemoteInfo & { url: string },
) {
  const explicitRepository = normalizeOptionalString(pr.headRepositoryNameWithOwner);
  if (explicitRepository) {
    return explicitRepository;
  }

  if (!pr.isCrossRepository) {
    return null;
  }

  const ownerLogin = normalizeOptionalString(pr.headRepositoryOwnerLogin);
  const repositoryName = parseRepositoryNameFromPullRequestUrl(pr.url);
  if (!ownerLogin || !repositoryName) {
    return null;
  }

  return `${ownerLogin}/${repositoryName}`;
}

function matchesBranchHeadContext(
  pr: PullRequestInfo,
  headContext: Pick<
    BranchHeadContext,
    "headBranch" | "headRepositoryNameWithOwner" | "headRepositoryOwnerLogin" | "isCrossRepository"
  >,
): boolean {
  if (pr.headRefName !== headContext.headBranch) {
    return false;
  }

  const expectedHeadRepository = normalizeOptionalRepositoryNameWithOwner(
    headContext.headRepositoryNameWithOwner,
  );
  const expectedHeadOwner =
    normalizeOptionalOwnerLogin(headContext.headRepositoryOwnerLogin) ??
    parseRepositoryOwnerLogin(expectedHeadRepository);
  const prHeadRepository = normalizeOptionalRepositoryNameWithOwner(
    resolvePullRequestHeadRepositoryNameWithOwner(pr),
  );
  const prHeadOwner =
    normalizeOptionalOwnerLogin(pr.headRepositoryOwnerLogin) ??
    parseRepositoryOwnerLogin(prHeadRepository);

  if (headContext.isCrossRepository) {
    if (pr.isCrossRepository === false) {
      return false;
    }
    if ((expectedHeadRepository || expectedHeadOwner) && !prHeadRepository && !prHeadOwner) {
      return false;
    }
    if (expectedHeadRepository && prHeadRepository && expectedHeadRepository !== prHeadRepository) {
      return false;
    }
    if (expectedHeadOwner && prHeadOwner && expectedHeadOwner !== prHeadOwner) {
      return false;
    }
    return true;
  }

  if (pr.isCrossRepository === true) {
    return false;
  }
  if (expectedHeadRepository && prHeadRepository && expectedHeadRepository !== prHeadRepository) {
    return false;
  }
  if (expectedHeadOwner && prHeadOwner && expectedHeadOwner !== prHeadOwner) {
    return false;
  }
  return true;
}

function toPullRequestInfo(summary: ChangeRequest): PullRequestInfo {
  return {
    number: summary.number,
    title: summary.title,
    url: summary.url,
    baseRefName: summary.baseRefName,
    headRefName: summary.headRefName,
    state: summary.state ?? "open",
    updatedAt: summary.updatedAt,
    ...(summary.isCrossRepository !== undefined
      ? { isCrossRepository: summary.isCrossRepository }
      : {}),
    ...(summary.headRepositoryNameWithOwner !== undefined
      ? { headRepositoryNameWithOwner: summary.headRepositoryNameWithOwner }
      : {}),
    ...(summary.headRepositoryOwnerLogin !== undefined
      ? { headRepositoryOwnerLogin: summary.headRepositoryOwnerLogin }
      : {}),
  };
}

function gitManagerError(operation: string, detail: string, cause?: unknown): GitManagerError {
  return new GitManagerError({
    operation,
    detail,
    ...(cause !== undefined ? { cause } : {}),
  });
}

function limitContext(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n\n[truncated]`;
}

function shortenSha(sha: string | undefined): string | null {
  if (!sha) return null;
  return sha.slice(0, SHORT_SHA_LENGTH);
}

function truncateText(
  value: string | undefined,
  maxLength = TOAST_DESCRIPTION_MAX,
): string | undefined {
  if (!value) return undefined;
  if (value.length <= maxLength) return value;
  if (maxLength <= 3) return "...".slice(0, maxLength);
  return `${value.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

function withDescription(title: string, description: string | undefined) {
  return description ? { title, description } : { title };
}

function summarizeGitActionResult(
  result: Pick<GitRunStackedActionResult, "commit" | "push" | "pr">,
  terms: ChangeRequestTerminology,
): {
  title: string;
  description?: string;
} {
  if (result.pr.status === "created" || result.pr.status === "opened_existing") {
    const prNumber = result.pr.number ? ` #${result.pr.number}` : "";
    const title = `${result.pr.status === "created" ? "Created" : "Opened"} ${terms.shortLabel}${prNumber}`;
    return withDescription(title, truncateText(result.pr.title));
  }

  if (result.push.status === "pushed") {
    const shortSha = shortenSha(result.commit.commitSha);
    const branch = result.push.upstreamBranch ?? result.push.branch;
    const pushedCommitPart = shortSha ? ` ${shortSha}` : "";
    const branchPart = branch ? ` to ${branch}` : "";
    return withDescription(
      `Pushed${pushedCommitPart}${branchPart}`,
      truncateText(result.commit.subject),
    );
  }

  if (result.commit.status === "created") {
    const shortSha = shortenSha(result.commit.commitSha);
    const title = shortSha ? `Committed ${shortSha}` : "Committed changes";
    return withDescription(title, truncateText(result.commit.subject));
  }

  return { title: "Done" };
}

function sanitizeCommitMessage(generated: {
  subject: string;
  body: string;
  branch?: string | undefined;
}): {
  subject: string;
  body: string;
  branch?: string | undefined;
} {
  const rawSubject = generated.subject.trim().split(/\r?\n/g)[0]?.trim() ?? "";
  const subject = rawSubject.replace(/[.]+$/g, "").trim();
  const safeSubject = subject.length > 0 ? subject.slice(0, 72).trimEnd() : "Update project files";
  return {
    subject: safeSubject,
    body: generated.body.trim(),
    ...(generated.branch !== undefined ? { branch: generated.branch } : {}),
  };
}

function sanitizeProgressText(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length <= MAX_PROGRESS_TEXT_LENGTH) {
    return trimmed;
  }
  return trimmed.slice(0, MAX_PROGRESS_TEXT_LENGTH).trimEnd();
}

/** The model and the writing policy for generated commit and pull request text. */
interface GitWriting {
  readonly modelSelection: ModelSelection;
  /**
   * The writing style, the user's instructions and the repository's examples. Resolved on
   * first use and at most once per action, so only generated text pays for its reads.
   */
  readonly policy: Effect.Effect<TextGenerationPolicy | undefined>;
  /**
   * Generated pull request descriptions follow the repository's template: the checkout's project
   * may override the node setting. Resolved when the pull request step runs.
   */
  readonly pullRequestTemplates: Effect.Effect<boolean>;
}

/**
 * The user's commit and pull request instructions without a style, or nothing when none are
 * set: the policy when the writing style module cannot load. Built here, not from the presets,
 * so boot still loads none of the writing style code.
 */
function instructionsOnlyWritingPolicy(
  settings: Pick<ServerSettings, "commitMessageInstructions" | "pullRequestInstructions">,
): TextGenerationPolicy | undefined {
  const commitInstructions = settings.commitMessageInstructions.trim();
  const changeRequestInstructions = settings.pullRequestInstructions.trim();
  if (!commitInstructions && !changeRequestInstructions) return undefined;
  return {
    kind: "custom",
    inferRepositoryConventions: false,
    ...(commitInstructions ? { commitInstructions } : {}),
    ...(changeRequestInstructions ? { changeRequestInstructions } : {}),
  };
}

interface CommitAndBranchSuggestion {
  subject: string;
  body: string;
  branch?: string | undefined;
  commitMessage: string;
  /** Set for a staged-only commit: what the commit must still find staged. */
  stagedIndex?: GitStagedIndexGuard | undefined;
}

/** Which changes a commit records: selected files, every change, or exactly the index. */
type CommitSelection = Pick<GitRunStackedActionInput, "filePaths" | "stagedOnly">;

/** The user's own pull request text and draft choice, from `prTitle` / `prBody` / `prDraft`. */
interface PullRequestStepOptions {
  readonly title?: string;
  readonly body?: string;
  readonly draft?: true;
}

function isCommitAction(
  action: GitStackedAction,
): action is "commit" | "commit_push" | "commit_push_pr" {
  return action === "commit" || action === "commit_push" || action === "commit_push_pr";
}

function formatCommitMessage(subject: string, body: string): string {
  const trimmedBody = body.trim();
  if (trimmedBody.length === 0) {
    return subject;
  }
  return `${subject}\n\n${trimmedBody}`;
}

function parseCustomCommitMessage(raw: string): { subject: string; body: string } | null {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (normalized.length === 0) {
    return null;
  }

  const [firstLine, ...rest] = normalized.split("\n");
  const subject = firstLine?.trim() ?? "";
  if (subject.length === 0) {
    return null;
  }

  return {
    subject,
    body: rest.join("\n").trim(),
  };
}

function appendUnique(values: string[], next: string | null | undefined): void {
  const trimmed = next?.trim() ?? "";
  if (trimmed.length === 0 || values.includes(trimmed)) {
    return;
  }
  values.push(trimmed);
}

const CLOSING_ISSUE_REFERENCE_PATTERN =
  /\b(?:close[sd]?|fixe?[sd]?|resolve[sd]?)\s+#(?<number>\d+)\b/giu;

function uniquePositiveIssueNumbers(numbers: ReadonlyArray<number> | undefined): number[] {
  if (!numbers) return [];
  const seen = new Set<number>();
  const unique: number[] = [];
  for (const number of numbers) {
    if (!Number.isInteger(number) || number <= 0 || seen.has(number)) continue;
    seen.add(number);
    unique.push(number);
  }
  return unique;
}

function appendClosingIssueReferences(
  body: string,
  issueNumbers: ReadonlyArray<number> | undefined,
): string {
  const uniqueNumbers = uniquePositiveIssueNumbers(issueNumbers);
  if (uniqueNumbers.length === 0) return body;

  const alreadyClosing = new Set<number>();
  for (const match of body.matchAll(CLOSING_ISSUE_REFERENCE_PATTERN)) {
    const rawNumber = match.groups?.number;
    if (!rawNumber) continue;
    const parsed = Number.parseInt(rawNumber, 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      alreadyClosing.add(parsed);
    }
  }

  const missingReferences = uniqueNumbers
    .filter((number) => !alreadyClosing.has(number))
    .map((number) => `Fixes #${number}`);
  if (missingReferences.length === 0) return body;

  return `${body.trimEnd()}\n\n${missingReferences.join("\n")}\n`;
}

function toStatusPr(pr: PullRequestInfo): {
  number: number;
  title: string;
  url: string;
  baseRef: string;
  headRef: string;
  state: "open" | "closed" | "merged";
} {
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    baseRef: pr.baseRefName,
    headRef: pr.headRefName,
    state: pr.state,
  };
}

function normalizePullRequestReference(reference: string): string {
  const trimmed = reference.trim();
  const hashNumber = /^#(\d+)$/.exec(trimmed);
  return hashNumber?.[1] ?? trimmed;
}

function toResolvedPullRequest(pr: {
  number: number;
  title: string;
  url: string;
  baseRefName: string;
  headRefName: string;
  state?: "open" | "closed" | "merged";
}): ResolvedPullRequest {
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    baseBranch: pr.baseRefName,
    headBranch: pr.headRefName,
    state: pr.state ?? "open",
  };
}

function shouldPreferSshRemote(url: string | null): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  return trimmed.startsWith("git@") || trimmed.startsWith("ssh://");
}

function toPullRequestHeadRemoteInfo(pr: {
  isCrossRepository?: boolean | undefined;
  headRepositoryNameWithOwner?: string | null | undefined;
  headRepositoryOwnerLogin?: string | null | undefined;
}): PullRequestHeadRemoteInfo {
  return {
    ...(pr.isCrossRepository !== undefined ? { isCrossRepository: pr.isCrossRepository } : {}),
    ...(pr.headRepositoryNameWithOwner !== undefined
      ? { headRepositoryNameWithOwner: pr.headRepositoryNameWithOwner }
      : {}),
    ...(pr.headRepositoryOwnerLogin !== undefined
      ? { headRepositoryOwnerLogin: pr.headRepositoryOwnerLogin }
      : {}),
  };
}

export interface MakeGitManagerOptions {
  /** Loads the writing style module; tests replace it with a load that fails. */
  readonly importGitWritingPolicy?: () => Promise<typeof import("./gitWritingPolicy.ts")>;
}

export const makeGitManager = Effect.fn("makeGitManager")(function* (
  managerOptions?: MakeGitManagerOptions,
) {
  const gitCore = yield* GitVcsDriver;
  const sourceControlProviders = yield* SourceControlProviderRegistry;
  const textGeneration = yield* TextGeneration;
  const projectSetupScriptRunner = yield* ProjectSetupScriptRunner;
  const projectQueries = yield* Effect.serviceOption(ProjectionSnapshotQuery);

  const sourceControlProvider = (cwd: string) => sourceControlProviders.resolve({ cwd });
  const serverSettingsService = yield* ServerSettingsService;
  // A pull request checkout (its fetches, its worktree) cut off by a restart is left half made.
  const restartWork = yield* RestartSensitiveWork;

  const createProgressEmitter = (
    input: { cwd: string; action: GitStackedAction },
    options?: GitRunStackedActionOptions,
  ) => {
    const actionId = options?.actionId ?? randomUUID();
    const reporter = options?.progressReporter;

    const emit = (event: GitActionProgressPayload) =>
      reporter
        ? reporter.publish({
            actionId,
            cwd: input.cwd,
            action: input.action,
            ...event,
          } as GitActionProgressEvent)
        : Effect.void;

    return {
      actionId,
      emit,
    };
  };

  const configurePullRequestHeadUpstreamBase = Effect.fn("configurePullRequestHeadUpstream")(
    function* (
      cwd: string,
      pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
      localBranch = pullRequest.headBranch,
    ) {
      const repositoryNameWithOwner = resolveHeadRepositoryNameWithOwner(pullRequest) ?? "";
      if (repositoryNameWithOwner.length === 0 && pullRequest.isCrossRepository !== true) {
        const remoteName = yield* gitCore.resolvePrimaryRemoteName(cwd);
        yield* gitCore.fetchRemoteTrackingBranch({
          cwd,
          remoteName,
          remoteBranch: pullRequest.headBranch,
        });
        yield* gitCore.setBranchUpstream({
          cwd,
          branch: localBranch,
          remoteName,
          remoteBranch: pullRequest.headBranch,
        });
        return;
      }

      if (repositoryNameWithOwner.length === 0) {
        return;
      }

      const cloneUrls = yield* (yield* sourceControlProvider(cwd)).getRepositoryCloneUrls({
        cwd,
        repository: repositoryNameWithOwner,
      });
      const originRemoteUrl = yield* gitCore.readConfigValue(cwd, "remote.origin.url");
      const remoteUrl = shouldPreferSshRemote(originRemoteUrl) ? cloneUrls.sshUrl : cloneUrls.url;
      const preferredRemoteName =
        pullRequest.headRepositoryOwnerLogin?.trim() ||
        repositoryNameWithOwner.split("/")[0]?.trim() ||
        "fork";
      const remoteName = yield* gitCore.ensureRemote({
        cwd,
        preferredName: preferredRemoteName,
        url: remoteUrl,
      });

      yield* gitCore.fetchRemoteTrackingBranch({
        cwd,
        remoteName,
        remoteBranch: pullRequest.headBranch,
      });
      yield* gitCore.setBranchUpstream({
        cwd,
        branch: localBranch,
        remoteName,
        remoteBranch: pullRequest.headBranch,
      });
    },
  );

  const configurePullRequestHeadUpstream = (
    cwd: string,
    pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
    localBranch = pullRequest.headBranch,
  ) =>
    configurePullRequestHeadUpstreamBase(cwd, pullRequest, localBranch).pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          `GitManager.configurePullRequestHeadUpstream: failed to configure upstream for ${localBranch} -> ${pullRequest.headBranch} in ${cwd}: ${error.message}`,
        ).pipe(Effect.asVoid),
      ),
    );

  const materializePullRequestHeadBranchBase = Effect.fn("materializePullRequestHeadBranch")(
    function* (
      cwd: string,
      pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
      localBranch = pullRequest.headBranch,
    ) {
      const repositoryNameWithOwner = resolveHeadRepositoryNameWithOwner(pullRequest) ?? "";

      if (repositoryNameWithOwner.length === 0) {
        yield* gitCore.fetchPullRequestBranch({
          cwd,
          prNumber: pullRequest.number,
          branch: localBranch,
        });
        return;
      }

      const cloneUrls = yield* (yield* sourceControlProvider(cwd)).getRepositoryCloneUrls({
        cwd,
        repository: repositoryNameWithOwner,
      });
      const originRemoteUrl = yield* gitCore.readConfigValue(cwd, "remote.origin.url");
      const remoteUrl = shouldPreferSshRemote(originRemoteUrl) ? cloneUrls.sshUrl : cloneUrls.url;
      const preferredRemoteName =
        pullRequest.headRepositoryOwnerLogin?.trim() ||
        repositoryNameWithOwner.split("/")[0]?.trim() ||
        "fork";
      const remoteName = yield* gitCore.ensureRemote({
        cwd,
        preferredName: preferredRemoteName,
        url: remoteUrl,
      });

      // The local branch may be the user's own (a same-repository pull request's
      // head branch): never rewind commits it has that the head lacks.
      yield* gitCore.fetchRemoteBranch({
        cwd,
        remoteName,
        remoteBranch: pullRequest.headBranch,
        localBranch,
        keepLocalCommits: true,
      });
      yield* gitCore.setBranchUpstream({
        cwd,
        branch: localBranch,
        remoteName,
        remoteBranch: pullRequest.headBranch,
      });
    },
  );

  const materializePullRequestHeadBranch = (
    cwd: string,
    pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
    localBranch = pullRequest.headBranch,
  ) =>
    materializePullRequestHeadBranchBase(cwd, pullRequest, localBranch).pipe(
      Effect.catch(() =>
        gitCore.fetchPullRequestBranch({
          cwd,
          prNumber: pullRequest.number,
          branch: localBranch,
        }),
      ),
    );
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const tempDir = process.env.TMPDIR ?? process.env.TEMP ?? process.env.TMP ?? "/tmp";
  const canonicalizeExistingPath = (value: string) =>
    fileSystem.realPath(value).pipe(Effect.catch(() => Effect.succeed(value)));
  const normalizeStatusCacheKey = canonicalizeExistingPath;
  const nonRepositoryStatusDetails: GitStatusDetails = {
    isRepo: false,
    hasOriginRemote: false,
    isDefaultBranch: false,
    branch: null,
    upstreamRef: null,
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
    hasUpstream: false,
    aheadCount: 0,
    behindCount: 0,
    aheadOfDefaultCount: 0,
  };
  // The details behind the latest local status per checkout, so the remote
  // half that usually follows it does not run the whole local pipeline again.
  // Each entry records the generations it was read under: an invalidation
  // since then (a git action, agent turn) discards it; a successful fetch only
  // makes the remote half recompute its upstream counts.
  const localStatusDetailsByCwd = new Map<
    string,
    {
      readonly atMs: number;
      readonly localGeneration: number;
      readonly fetchGeneration: number;
      readonly details: GitStatusDetails;
    }
  >();
  const localStatusGenerations = makeCheckoutGenerations(STATUS_RESULT_CACHE_CAPACITY);
  const statusFetchGenerations = makeCheckoutGenerations(STATUS_RESULT_CACHE_CAPACITY);
  const LOCAL_STATUS_DETAILS_TTL_MS = Duration.toMillis(LOCAL_STATUS_RESULT_CACHE_TTL);
  const readLocalStatus = Effect.fn("readLocalStatus")(function* (cwd: string) {
    // Stamped when the read starts: what it saw predates anything after that.
    const atMs = Date.now();
    const localGeneration = localStatusGenerations.get(cwd);
    const fetchGeneration = statusFetchGenerations.get(cwd);
    const details = yield* gitCore
      .statusDetailsLocal(cwd)
      .pipe(
        Effect.catchIf(isNotGitRepositoryError, () => Effect.succeed(nonRepositoryStatusDetails)),
      );
    localStatusDetailsByCwd.delete(cwd);
    localStatusDetailsByCwd.set(cwd, { atMs, localGeneration, fetchGeneration, details });
    if (localStatusDetailsByCwd.size > STATUS_RESULT_CACHE_CAPACITY) {
      const oldest = localStatusDetailsByCwd.keys().next().value;
      if (oldest !== undefined) localStatusDetailsByCwd.delete(oldest);
    }
    const hostingProvider = details.isRepo
      ? yield* resolveHostingProvider(cwd, details.branch)
      : null;

    return {
      isRepo: details.isRepo,
      ...(hostingProvider ? { sourceControlProvider: hostingProvider } : {}),
      hasPrimaryRemote: details.hasOriginRemote,
      isDefaultRef: details.isDefaultBranch,
      refName: details.branch,
      hasWorkingTreeChanges: details.hasWorkingTreeChanges,
      workingTree: details.workingTree,
      ...(details.committed ? { committed: details.committed } : {}),
    } satisfies VcsStatusLocalResult;
  });
  const localStatusResultCache = yield* Cache.makeWith(readLocalStatus, {
    capacity: STATUS_RESULT_CACHE_CAPACITY,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? LOCAL_STATUS_RESULT_CACHE_TTL : Duration.zero),
  });
  const forgetLocalStatusDetails = (cacheKey: string) => {
    // Also discards a read still in flight, which captured the old generation.
    localStatusGenerations.bump(cacheKey);
    localStatusDetailsByCwd.delete(cacheKey);
  };
  const invalidateLocalStatusResultCache = (cwd: string) =>
    normalizeStatusCacheKey(cwd).pipe(
      Effect.flatMap((cacheKey) =>
        Effect.andThen(
          Effect.sync(() => forgetLocalStatusDetails(cacheKey)),
          Cache.invalidate(localStatusResultCache, cacheKey),
        ),
      ),
    );
  /**
   * The details of a fresh local status read for this checkout, if any. After
   * a fetch since that read only the upstream counts are recomputed (a
   * `rev-list`, no working-tree scan); null when there is nothing to reuse.
   */
  const reuseRecentLocalStatusDetails = Effect.fn("reuseRecentLocalStatusDetails")(function* (
    cwd: string,
  ) {
    const entry = localStatusDetailsByCwd.get(cwd);
    if (!entry) return null;
    if (
      Date.now() - entry.atMs >= LOCAL_STATUS_DETAILS_TTL_MS ||
      entry.localGeneration !== localStatusGenerations.get(cwd)
    ) {
      localStatusDetailsByCwd.delete(cwd);
      return null;
    }
    if (entry.fetchGeneration === statusFetchGenerations.get(cwd)) {
      return entry.details;
    }
    return yield* gitCore
      .refreshStatusTracking(cwd, entry.details)
      .pipe(Effect.catch(() => Effect.succeed(null)));
  });
  const probeBranchPublished = Effect.fn("probeBranchPublished")(function* (
    cwd: string,
    branch: string,
    upstreamRef: string | null,
  ) {
    if (upstreamRef !== null) {
      return true;
    }

    return yield* Effect.gen(function* () {
      const remotes = (yield* gitCore.readConfigSnapshot(cwd)).remoteNames;
      if (remotes.length === 0) {
        // A provider may still infer repository context outside local remotes.
        return null;
      }

      // Only the branch's own remote refs, not every remote ref of the repository.
      const refsResult = yield* gitCore.execute({
        operation: "GitManager.probeBranchPublished.remoteRefs",
        cwd,
        args: [
          "for-each-ref",
          "--format=%(refname)",
          ...remotes.map((remote) => `refs/remotes/${remote}/${branch}`),
        ],
        readOnly: true,
      });
      const remoteRefs = new Set(
        refsResult.stdout
          .split("\n")
          .map((ref) => ref.trim())
          .filter((ref) => ref.length > 0),
      );
      return remotes.some((remote) => remoteRefs.has(`refs/remotes/${remote}/${branch}`));
    }).pipe(Effect.catch(() => Effect.succeed(null)));
  });
  // Reads the current remote-tracking refs; a fetch, when wanted, happens
  // before (see `remoteStatus`).
  const readRemoteStatus = Effect.fn("readRemoteStatus")(function* (cwd: string) {
    const details =
      (yield* reuseRecentLocalStatusDetails(cwd)) ??
      (yield* gitCore
        .statusDetailsLocal(cwd)
        .pipe(Effect.catchIf(isNotGitRepositoryError, () => Effect.succeed(null))));
    if (details === null || !details.isRepo) {
      return null;
    }

    const shouldQueryPullRequests =
      details.branch !== null &&
      ((yield* probeBranchPublished(cwd, details.branch, details.upstreamRef)) ?? true) &&
      // Change requests live on a recognized hosting provider. A repository without one (no
      // remote yet, or an unrecognized host) has none to report; that is not a status failure.
      (yield* sourceControlProvider(cwd)).kind !== "unknown";
    const pr =
      details.branch !== null && shouldQueryPullRequests
        ? yield* findLatestPr(cwd, {
            branch: details.branch,
            upstreamRef: details.upstreamRef,
            isDefaultBranch: details.isDefaultBranch,
          }).pipe(
            Effect.map(({ match: latest }) => {
              if (!latest) return null;
              // On the default branch, only surface open PRs.
              // Merged/closed matches are usually reverse-merge history, not the thread's PR context.
              if (details.isDefaultBranch && latest.state !== "open") return null;
              return toStatusPr(latest);
            }),
          )
        : null;

    return {
      hasUpstream: details.hasUpstream,
      upstreamRef: details.upstreamRef,
      // Read with the counts, so with nothing ahead it is a commit of the upstream.
      ...(details.headCommit ? { headCommit: details.headCommit } : {}),
      aheadCount: details.aheadCount,
      behindCount: details.behindCount,
      aheadOfDefaultCount: details.aheadOfDefaultCount,
      pr,
    } satisfies VcsStatusRemoteResult;
  });
  const remoteStatusResultCache = yield* Cache.makeWith(readRemoteStatus, {
    capacity: STATUS_RESULT_CACHE_CAPACITY,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? REMOTE_STATUS_RESULT_CACHE_TTL : Duration.zero),
  });

  const readConfigValueNullable = (cwd: string, key: string) =>
    gitCore.readConfigValue(cwd, key).pipe(Effect.catch(() => Effect.succeed(null)));
  /**
   * Status-path config reads: one cached `git config --list` per checkout
   * answers every key; falls back to single reads if it cannot be listed.
   */
  const readStatusConfigValues = (cwd: string) =>
    gitCore.readConfigSnapshot(cwd).pipe(
      Effect.map((snapshot) => (key: string) => Effect.succeed(snapshot.get(key))),
      Effect.catch(() => Effect.succeed((key: string) => readConfigValueNullable(cwd, key))),
    );

  const resolveHostingProvider = Effect.fn("resolveHostingProvider")(function* (
    cwd: string,
    branch: string | null,
  ) {
    const readConfig = yield* readStatusConfigValues(cwd);
    const preferredRemoteName =
      branch === null ? "origin" : ((yield* readConfig(`branch.${branch}.remote`)) ?? "origin");
    const remoteUrl =
      (yield* readConfig(`remote.${preferredRemoteName}.url`)) ??
      (yield* readConfig("remote.origin.url"));

    return remoteUrl ? sourceControlProviders.detectProviderFromRemoteUrl(remoteUrl) : null;
  });

  const resolveRemoteRepositoryContext = Effect.fn("resolveRemoteRepositoryContext")(function* (
    readConfig: (key: string) => Effect.Effect<string | null>,
    remoteName: string | null,
  ) {
    if (!remoteName) {
      return {
        repositoryNameWithOwner: null,
        ownerLogin: null,
      };
    }

    const remoteUrl = yield* readConfig(`remote.${remoteName}.url`);
    const repositoryNameWithOwner = parseGitHubRepositoryNameWithOwnerFromRemoteUrl(remoteUrl);
    return {
      repositoryNameWithOwner,
      ownerLogin: parseRepositoryOwnerLogin(repositoryNameWithOwner),
    };
  });

  const resolveBranchHeadContext = Effect.fn("resolveBranchHeadContext")(function* (
    cwd: string,
    details: { branch: string; upstreamRef: string | null },
    options?: { readonly statusRead?: boolean },
  ) {
    // Status reads share the cached config snapshot; mutation flows read live.
    const readConfig = options?.statusRead
      ? yield* readStatusConfigValues(cwd)
      : (key: string) => readConfigValueNullable(cwd, key);
    const remoteName = yield* readConfig(`branch.${details.branch}.remote`);
    const headBranchFromUpstream = details.upstreamRef
      ? extractBranchNameFromRemoteRef(details.upstreamRef, { remoteName })
      : "";
    const headBranch = headBranchFromUpstream.length > 0 ? headBranchFromUpstream : details.branch;
    const shouldProbeLocalBranchSelector =
      headBranchFromUpstream.length === 0 || headBranch === details.branch;

    const [remoteRepository, originRepository] = yield* Effect.all(
      [
        resolveRemoteRepositoryContext(readConfig, remoteName),
        resolveRemoteRepositoryContext(readConfig, "origin"),
      ],
      { concurrency: "unbounded" },
    );

    const isCrossRepository =
      remoteRepository.repositoryNameWithOwner !== null &&
      originRepository.repositoryNameWithOwner !== null
        ? remoteRepository.repositoryNameWithOwner.toLowerCase() !==
          originRepository.repositoryNameWithOwner.toLowerCase()
        : remoteName !== null &&
          remoteName !== "origin" &&
          remoteRepository.repositoryNameWithOwner !== null;

    const ownerHeadSelector =
      remoteRepository.ownerLogin && headBranch.length > 0
        ? `${remoteRepository.ownerLogin}:${headBranch}`
        : null;
    const remoteAliasHeadSelector =
      remoteName && headBranch.length > 0 ? `${remoteName}:${headBranch}` : null;
    const shouldProbeRemoteOwnedSelectors =
      isCrossRepository || (remoteName !== null && remoteName !== "origin");

    const headSelectors: string[] = [];
    if (isCrossRepository && shouldProbeRemoteOwnedSelectors) {
      appendUnique(headSelectors, ownerHeadSelector);
      appendUnique(
        headSelectors,
        remoteAliasHeadSelector !== ownerHeadSelector ? remoteAliasHeadSelector : null,
      );
    }
    if (shouldProbeLocalBranchSelector) {
      appendUnique(headSelectors, details.branch);
    }
    appendUnique(headSelectors, headBranch !== details.branch ? headBranch : null);
    if (!isCrossRepository && shouldProbeRemoteOwnedSelectors) {
      appendUnique(headSelectors, ownerHeadSelector);
      appendUnique(
        headSelectors,
        remoteAliasHeadSelector !== ownerHeadSelector ? remoteAliasHeadSelector : null,
      );
    }

    return {
      localBranch: details.branch,
      headBranch,
      headSelectors,
      preferredHeadSelector:
        ownerHeadSelector && isCrossRepository ? ownerHeadSelector : headBranch,
      remoteName,
      headRepositoryNameWithOwner: remoteRepository.repositoryNameWithOwner,
      headRepositoryOwnerLogin: remoteRepository.ownerLogin,
      isCrossRepository,
    } satisfies BranchHeadContext;
  });

  const findOpenPr = Effect.fn("findOpenPr")(function* (
    cwd: string,
    headContext: Pick<
      BranchHeadContext,
      | "headBranch"
      | "headSelectors"
      | "headRepositoryNameWithOwner"
      | "headRepositoryOwnerLogin"
      | "isCrossRepository"
    >,
  ) {
    for (const headSelector of headContext.headSelectors) {
      const pullRequests = yield* (yield* sourceControlProvider(cwd)).listChangeRequests({
        cwd,
        headSelector,
        state: "open",
        limit: 1,
        includeStackSummary: false,
      });
      const normalizedPullRequests = pullRequests.map(toPullRequestInfo);

      const firstPullRequest = normalizedPullRequests.find((pullRequest) =>
        matchesBranchHeadContext(pullRequest, headContext),
      );
      if (firstPullRequest) {
        return {
          number: firstPullRequest.number,
          title: firstPullRequest.title,
          url: firstPullRequest.url,
          baseRefName: firstPullRequest.baseRefName,
          headRefName: firstPullRequest.headRefName,
          state: "open",
          updatedAt: Option.none(),
        } satisfies PullRequestInfo;
      }
    }

    return null;
  });

  const pullRequestIndex = yield* makePullRequestIndex;

  /** The forge repository a checkout's change requests live in; null without a known host. */
  const resolvePullRequestIndexTarget = (cwd: string) =>
    sourceControlProviders.resolveHandle({ cwd }).pipe(
      Effect.map((handle): PullRequestIndexTarget | null =>
        handle.context === null || handle.provider.kind === "unknown"
          ? null
          : {
              repository: pullRequestIndexRepositoryKey({
                providerKind: handle.provider.kind,
                remoteUrl: handle.context.remoteUrl,
              }),
              host: changeRequestHostKey({
                providerKind: handle.provider.kind,
                baseUrl: handle.context.provider.baseUrl,
              }),
              provider: handle.provider,
              context: handle.context,
            },
      ),
      Effect.catch(() => Effect.succeed(null)),
    );

  const repositoryListCache = makeRepositoryListCache();
  // Its own cache: page lists never join a background involvement read, and remote
  // refreshes leave it alone.
  const involvedListCache = makeRepositoryListCache();

  // The writing style code (presets, example reader) loads with the first generated text. No
  // result is kept here: the module system holds the loaded module, and a load that failed is
  // attempted again by the next action rather than failing every later one until a restart.
  const importGitWritingPolicy =
    managerOptions?.importGitWritingPolicy ?? (() => import("./gitWritingPolicy.ts"));

  /**
   * Example reads that fail or time out leave the examples out; they never fail the action.
   * When the module cannot load (an update replaced the running server's files), the style is
   * left out as well and the user's own instructions apply alone, as before writing styles.
   */
  const resolveWritingPolicy = (
    cwd: string,
    settings: ServerSettings,
    checkoutProjectId: Effect.Effect<string | null> | undefined,
  ): Effect.Effect<TextGenerationPolicy | undefined> =>
    Effect.tryPromise(() => importGitWritingPolicy()).pipe(
      Effect.matchEffect({
        onFailure: (error) =>
          Effect.logWarning("writing style failed to load; using the instructions alone", {
            cause: error.cause,
          }).pipe(Effect.as(instructionsOnlyWritingPolicy(settings))),
        onSuccess: ({ resolveGitWritingPolicy }) =>
          resolveGitWritingPolicy({
            cwd,
            settings,
            projectId: checkoutProjectId ?? Effect.succeed(null),
            git: gitCore,
            peekChangeRequestListings: resolvePullRequestIndexTarget(cwd).pipe(
              Effect.flatMap((target) =>
                target === null ? Effect.succeed([]) : pullRequestIndex.peek(target.repository),
              ),
            ),
          }),
      }),
    );

  // Pull request templates load on first use. One instance serves the pull request step and the
  // create dialog, so both share its cache; a load that failed gives no templates.
  let changeRequestTemplates: ChangeRequestTemplates | undefined;
  const withChangeRequestTemplates = <A>(
    use: (templates: ChangeRequestTemplates) => Effect.Effect<A>,
    orElse: Effect.Effect<A>,
  ) =>
    Effect.tryPromise(() => import("../sourceControl/changeRequestTemplates.ts")).pipe(
      Effect.matchEffect({
        onFailure: () => orElse,
        onSuccess: (module) =>
          use((changeRequestTemplates ??= module.makeChangeRequestTemplates(gitCore))),
      }),
    );

  const listChangeRequestTemplates: GitManagerShape["listChangeRequestTemplates"] = (input) =>
    withChangeRequestTemplates(
      (templates) => templates.list(input, sourceControlProvider(input.cwd)),
      Effect.succeed({ templates: [], generationTemplatePath: null }),
    );

  /**
   * Whether background reads to the target's forge are still paused after a rate limit. An
   * invalidation keeps the forge's held rate-limited answers while they are (the periodic
   * remote refresh would otherwise ask again every poll); a request of the user's that got
   * through ends a guessed pause, and the next invalidation drops them.
   */
  const forgeStillPaused = (target: PullRequestIndexTarget) =>
    inBackgroundProcessLane(forgePausedUntil(target.context)).pipe(
      Effect.map((pausedUntil) => pausedUntil !== null),
    );

  const invalidatePullRequestIndex = (cwd: string, options?: { readonly periodic?: boolean }) =>
    resolvePullRequestIndexTarget(cwd).pipe(
      Effect.flatMap((target) =>
        target === null
          ? Effect.void
          : Effect.cached(forgeStillPaused(target)).pipe(
              Effect.flatMap((keepHeldWhile) =>
                Effect.all(
                  [
                    // A poll knows of no change: the listing's TTL bounds its age, and an
                    // expired one is relisted only when the host's list version moved.
                    pullRequestIndex.invalidate(target.repository, {
                      keepHeldWhile,
                      periodic: options?.periodic === true,
                    }),
                    // A refresh follows git actions, agent turns and polls, not edits made
                    // through Ryco: a row detail may stand on a fingerprint, given since the
                    // refresh unless it is a poll's.
                    repositoryListCache.invalidate(target.repository, {
                      keepHeldWhile,
                      revalidate: options?.periodic === true ? "reuse" : "fresh",
                    }),
                  ],
                  { discard: true },
                ),
              ),
            ),
      ),
    );

  const indexedChangeRequests: GitManagerShape["indexedChangeRequests"] = (input) =>
    resolvePullRequestIndexTarget(input.cwd).pipe(
      Effect.flatMap((target) =>
        target === null
          ? Effect.succeed(null)
          : pullRequestIndex
              .read({
                repository: target.repository,
                scope: input.scope,
                cwd: input.cwd,
                provider: target.provider,
                ...(input.fresh ? { fresh: true } : {}),
              })
              .pipe(Effect.map((listing) => listing.items)),
      ),
    );

  const invalidateRepositoryLists: GitManagerShape["invalidateRepositoryLists"] = (cwd) =>
    resolvePullRequestIndexTarget(cwd).pipe(
      Effect.flatMap((target) =>
        target === null
          ? Effect.void
          : Effect.all(
              [
                repositoryListCache.invalidate(target.repository, {
                  keepHeldWhile: forgeStillPaused(target),
                }),
                involvedListCache.invalidate(target.repository),
                target.host === null ? Effect.void : involvedListCache.invalidate(target.host),
              ],
              { discard: true },
            ),
      ),
    );

  const cachedInvolvedList: GitManagerShape["cachedInvolvedList"] = (input) =>
    resolvePullRequestIndexTarget(input.cwd).pipe(
      Effect.flatMap((target) => {
        const id = input.scope === "host" ? (target?.host ?? null) : (target?.repository ?? null);
        return id === null
          ? input.load
          : involvedListCache.get({
              repository: id,
              key: input.key,
              load: input.load,
              ttlMs: input.ttlMs,
              ...(input.maxAgeMs !== undefined ? { maxAgeMs: input.maxAgeMs } : {}),
              ...(input.settleTtlMs !== undefined ? { settleTtlMs: input.settleTtlMs } : {}),
            });
      }),
    );

  const cachedRepositoryList: GitManagerShape["cachedRepositoryList"] = (input) =>
    resolvePullRequestIndexTarget(input.cwd).pipe(
      Effect.flatMap((target) =>
        target === null
          ? input.load
          : repositoryListCache.get({
              repository: target.repository,
              key: input.key,
              load: input.load,
              ...(input.fresh ? { fresh: true } : {}),
              ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
              ...(input.maxAgeMs !== undefined ? { maxAgeMs: input.maxAgeMs } : {}),
              ...(input.lastGood !== undefined ? { lastGood: input.lastGood } : {}),
              ...(input.revalidate !== undefined ? { revalidate: input.revalidate } : {}),
            }),
      ),
    );

  const findLatestPrInIndex = Effect.fn("findLatestPrInIndex")(function* (
    cwd: string,
    target: PullRequestIndexTarget,
    headContext: BranchHeadContext,
    openOnly: boolean,
    noteServed: <V>(value: V) => V,
  ) {
    return yield* lookupIndexedChangeRequest({
      readListing: (scope) =>
        pullRequestIndex
          .read({
            repository: target.repository,
            scope,
            cwd,
            provider: target.provider,
          })
          .pipe(Effect.map(noteServed)),
      matches: (item) => {
        const pr = toPullRequestInfo(item);
        return matchesBranchHeadContext(pr, headContext) ? pr : null;
      },
      updatedAtMs: (pr) =>
        Option.match(pr.updatedAt, {
          onNone: () => null,
          onSome: (updatedAt) => DateTime.toEpochMillis(updatedAt),
        }),
      openOnly,
    });
  });

  const findLatestPr = Effect.fn("findLatestPr")(function* (
    cwd: string,
    details: { branch: string; upstreamRef: string | null; isDefaultBranch: boolean },
  ) {
    const headContext = yield* resolveBranchHeadContext(cwd, details, { statusRead: true });
    // A background reader may be answered from listings served while the forge
    // is rate limiting; the answer then says so.
    let servedWhilePaused = false;
    const noteServed = <V>(value: V): V => {
      if (pausedUntilOf(value) !== null) servedWhilePaused = true;
      return value;
    };
    // One listing per repository answers most branches; only a branch it
    // cannot answer for (older than the recent window) asks per head selector,
    // and those answers are cached per repository too. A failed listing fails
    // the lookup instead of fanning out into per-branch calls to the same host.
    const target = yield* resolvePullRequestIndexTarget(cwd);
    if (target !== null) {
      const indexed = yield* findLatestPrInIndex(
        cwd,
        target,
        headContext,
        details.isDefaultBranch,
        noteServed,
      );
      if (indexed.resolved) {
        return { match: indexed.match, servedWhilePaused };
      }
    }
    const parsedByNumber = new Map<number, PullRequestInfo>();

    for (const headSelector of headContext.headSelectors) {
      const pullRequests =
        target === null
          ? yield* (yield* sourceControlProvider(cwd)).listChangeRequests({
              cwd,
              headSelector,
              state: "all",
              limit: BRANCH_CHANGE_REQUEST_LIMIT,
              includeStackSummary: false,
              fields: "summary",
            })
          : yield* pullRequestIndex
              .readBranch({
                repository: target.repository,
                headSelector,
                cwd,
                provider: target.provider,
              })
              .pipe(Effect.map(noteServed));

      for (const pr of pullRequests.map(toPullRequestInfo)) {
        if (!matchesBranchHeadContext(pr, headContext)) {
          continue;
        }
        parsedByNumber.set(pr.number, pr);
      }
    }

    const parsed = Arr.sort(parsedByNumber.values(), pullRequestUpdatedAtDescOrder);

    const latestOpenPr = parsed.find((pr) => pr.state === "open");
    return {
      match: latestOpenPr ?? parsed[0] ?? null,
      servedWhilePaused,
    } satisfies LatestPullRequest;
  });

  const buildCompletionToast = Effect.fn("buildCompletionToast")(function* (
    cwd: string,
    result: Pick<GitRunStackedActionResult, "action" | "branch" | "commit" | "push" | "pr">,
  ) {
    const terms = yield* sourceControlProvider(cwd).pipe(
      Effect.map((provider) => getChangeRequestTerminologyForKind(provider.kind)),
      Effect.catch(() => Effect.succeed(getChangeRequestTerminologyForKind("unknown"))),
    );
    const summary = summarizeGitActionResult(result, terms);
    let latestOpenPr: PullRequestInfo | null = null;
    let currentBranchIsDefault = false;
    let finalBranchContext: {
      branch: string;
      upstreamRef: string | null;
      hasUpstream: boolean;
    } | null = null;

    if (result.action !== "commit") {
      const finalStatus = yield* gitCore.statusDetails(cwd);
      if (finalStatus.branch) {
        finalBranchContext = {
          branch: finalStatus.branch,
          upstreamRef: finalStatus.upstreamRef,
          hasUpstream: finalStatus.hasUpstream,
        };
        currentBranchIsDefault = finalStatus.isDefaultBranch;
      }
    }

    const explicitResultPr =
      (result.pr.status === "created" || result.pr.status === "opened_existing") && result.pr.url
        ? {
            url: result.pr.url,
            state: "open" as const,
          }
        : null;
    const shouldLookupExistingOpenPr =
      (result.action === "commit_push" || result.action === "push") &&
      result.push.status === "pushed" &&
      result.branch.status !== "created" &&
      !currentBranchIsDefault &&
      explicitResultPr === null &&
      finalBranchContext?.hasUpstream === true;

    if (shouldLookupExistingOpenPr && finalBranchContext) {
      latestOpenPr = yield* resolveBranchHeadContext(cwd, {
        branch: finalBranchContext.branch,
        upstreamRef: finalBranchContext.upstreamRef,
      }).pipe(
        Effect.flatMap((headContext) => findOpenPr(cwd, headContext)),
        Effect.catch(() => Effect.succeed(null)),
      );
    }

    const openPr = latestOpenPr ?? explicitResultPr;

    const cta =
      result.action === "commit" && result.commit.status === "created"
        ? {
            kind: "run_action" as const,
            label: "Push",
            action: { kind: "push" as const },
          }
        : (result.action === "push" ||
              result.action === "create_pr" ||
              result.action === "commit_push" ||
              result.action === "commit_push_pr") &&
            openPr?.url &&
            (!currentBranchIsDefault ||
              result.pr.status === "created" ||
              result.pr.status === "opened_existing")
          ? {
              kind: "open_pr" as const,
              label: `View ${terms.shortLabel}`,
              url: openPr.url,
            }
          : (result.action === "push" || result.action === "commit_push") &&
              result.push.status === "pushed" &&
              !currentBranchIsDefault
            ? {
                kind: "run_action" as const,
                label: `Create ${terms.shortLabel}`,
                action: { kind: "create_pr" as const },
              }
            : {
                kind: "none" as const,
              };

    return {
      ...summary,
      cta,
    };
  });

  const resolveBaseBranch = Effect.fn("resolveBaseBranch")(function* (
    cwd: string,
    branch: string,
    upstreamRef: string | null,
    headContext: Pick<BranchHeadContext, "isCrossRepository" | "remoteName">,
  ) {
    const configured = yield* gitCore.readConfigValue(cwd, `branch.${branch}.gh-merge-base`);
    if (configured) return configured;

    if (upstreamRef && !headContext.isCrossRepository) {
      const upstreamBranch = extractBranchNameFromRemoteRef(upstreamRef, {
        remoteName: headContext.remoteName,
      });
      if (upstreamBranch.length > 0 && upstreamBranch !== branch) {
        return upstreamBranch;
      }
    }

    const defaultFromProvider = yield* sourceControlProvider(cwd).pipe(
      Effect.flatMap((provider) => provider.getDefaultBranch({ cwd })),
      Effect.catch(() => Effect.succeed(null)),
    );
    if (defaultFromProvider) {
      return defaultFromProvider;
    }

    return "main";
  });

  const resolveCommitAndBranchSuggestion = Effect.fn("resolveCommitAndBranchSuggestion")(
    function* (input: {
      cwd: string;
      branch: string | null;
      commitMessage?: string;
      /** When true, also produce a semantic feature branch name. */
      includeBranch?: boolean;
      selection: CommitSelection;
      writing: GitWriting;
    }) {
      const stagedOnly = input.selection.stagedOnly;
      const readContext = stagedOnly
        ? gitCore.prepareStagedCommitContext(input.cwd, stagedOnly.expectedRevision)
        : gitCore.prepareCommitContext(input.cwd, input.selection.filePaths);
      const customCommit = parseCustomCommitMessage(input.commitMessage ?? "");
      // A generated message's writing policy (repository reads included) overlaps the context
      // read; a custom message needs neither the policy nor its reads. With nothing to commit
      // the policy is not awaited: a later pull request step joins the same cached run, and
      // the action's end stops it otherwise.
      const policyFiber = customCommit ? null : yield* Effect.forkChild(input.writing.policy);
      const context: (GitPreparedCommitContext & { stagedIndex?: GitStagedIndexGuard }) | null =
        yield* readContext;
      if (!context) {
        return null;
      }
      const stagedIndex = context.stagedIndex ? { stagedIndex: context.stagedIndex } : {};

      if (customCommit) {
        return {
          subject: customCommit.subject,
          body: customCommit.body,
          ...(input.includeBranch
            ? { branch: sanitizeFeatureBranchName(customCommit.subject) }
            : {}),
          commitMessage: formatCommitMessage(customCommit.subject, customCommit.body),
          ...stagedIndex,
        };
      }

      const policy = policyFiber ? yield* Fiber.join(policyFiber) : undefined;
      const generated = yield* textGeneration
        .generateCommitMessage({
          cwd: input.cwd,
          branch: input.branch,
          stagedSummary: limitContext(context.stagedSummary, 8_000),
          stagedPatch: limitContext(context.stagedPatch, 50_000),
          ...(input.includeBranch ? { includeBranch: true } : {}),
          modelSelection: input.writing.modelSelection,
          policy,
        })
        .pipe(Effect.map((result) => sanitizeCommitMessage(result)));

      return {
        subject: generated.subject,
        body: generated.body,
        ...(generated.branch !== undefined ? { branch: generated.branch } : {}),
        commitMessage: formatCommitMessage(generated.subject, generated.body),
        ...stagedIndex,
      };
    },
  );

  const runCommitStep = Effect.fn("runCommitStep")(function* (
    writing: GitWriting,
    cwd: string,
    action: "commit" | "commit_push" | "commit_push_pr",
    branch: string | null,
    commitMessage?: string,
    preResolvedSuggestion?: CommitAndBranchSuggestion,
    selection: CommitSelection = {},
    progressReporter?: GitActionProgressReporter,
    actionId?: string,
  ) {
    const emit = (event: GitActionProgressPayload) =>
      progressReporter && actionId
        ? progressReporter.publish({
            actionId,
            cwd,
            action,
            ...event,
          } as GitActionProgressEvent)
        : Effect.void;

    let suggestion: CommitAndBranchSuggestion | null | undefined = preResolvedSuggestion;
    if (!suggestion) {
      const needsGeneration = !commitMessage?.trim();
      if (needsGeneration) {
        yield* emit({
          kind: "phase_started",
          phase: "commit",
          label: "Generating commit message...",
        });
      }
      suggestion = yield* resolveCommitAndBranchSuggestion({
        cwd,
        branch,
        ...(commitMessage ? { commitMessage } : {}),
        selection,
        writing,
      });
    }
    if (!suggestion) {
      return { status: "skipped_no_changes" as const };
    }
    if (selection.stagedOnly && !suggestion.stagedIndex) {
      return yield* gitManagerError("runCommitStep", "Staged-only commit lost its staged index.");
    }

    yield* emit({
      kind: "phase_started",
      phase: "commit",
      label: "Committing...",
    });

    let currentHookName: string | null = null;
    const commitProgress =
      progressReporter && actionId
        ? {
            onOutputLine: ({ stream, text }: { stream: "stdout" | "stderr"; text: string }) => {
              const sanitized = sanitizeProgressText(text);
              if (!sanitized) {
                return Effect.void;
              }
              return emit({
                kind: "hook_output",
                hookName: currentHookName,
                stream,
                text: sanitized,
              });
            },
            onHookStarted: (hookName: string) => {
              currentHookName = hookName;
              return emit({
                kind: "hook_started",
                hookName,
              });
            },
            onHookFinished: ({
              hookName,
              exitCode,
              durationMs,
            }: {
              hookName: string;
              exitCode: number | null;
              durationMs: number | null;
            }) => {
              if (currentHookName === hookName) {
                currentHookName = null;
              }
              return emit({
                kind: "hook_finished",
                hookName,
                exitCode,
                durationMs,
              });
            },
          }
        : null;
    const { commitSha } = yield* gitCore.commit(cwd, suggestion.subject, suggestion.body, {
      timeoutMs: COMMIT_TIMEOUT_MS,
      ...(commitProgress ? { progress: commitProgress } : {}),
      ...(suggestion.stagedIndex ? { stagedIndex: { ...suggestion.stagedIndex, branch } } : {}),
    });
    if (currentHookName !== null) {
      yield* emit({
        kind: "hook_finished",
        hookName: currentHookName,
        exitCode: 0,
        durationMs: null,
      });
      currentHookName = null;
    }
    return {
      status: "created" as const,
      commitSha,
      subject: suggestion.subject,
    };
  });

  const runPrStep = Effect.fn("runPrStep")(function* (
    writing: GitWriting,
    cwd: string,
    fallbackBranch: string | null,
    linkedIssueNumbers: ReadonlyArray<number> | undefined,
    emit: GitActionProgressEmitter,
    options: PullRequestStepOptions,
  ) {
    const provider = yield* sourceControlProvider(cwd);
    const terms = getChangeRequestTerminologyForKind(provider.kind);
    const details = yield* gitCore.statusDetails(cwd);
    const branch = details.branch ?? fallbackBranch;
    if (!branch) {
      return yield* gitManagerError(
        "runPrStep",
        "Cannot create a pull request from detached HEAD.",
      );
    }
    if (!details.hasUpstream) {
      return yield* gitManagerError(
        "runPrStep",
        "Current branch has not been pushed. Push before creating a PR.",
      );
    }

    const headContext = yield* resolveBranchHeadContext(cwd, {
      branch,
      upstreamRef: details.upstreamRef,
    });

    const existing = yield* findOpenPr(cwd, headContext);
    if (existing) {
      return {
        status: "opened_existing" as const,
        url: existing.url,
        number: existing.number,
        baseBranch: existing.baseRefName,
        headBranch: existing.headRefName,
        title: existing.title,
      };
    }

    const baseBranch = yield* resolveBaseBranch(cwd, branch, details.upstreamRef, headContext);
    // Text the user wrote wins; only what is missing is generated, and nothing when both are given.
    const content =
      options.title !== undefined && options.body !== undefined
        ? { title: options.title, body: options.body }
        : yield* Effect.gen(function* () {
            yield* emit({
              kind: "phase_started",
              phase: "pr",
              label: `Generating ${terms.shortLabel} content...`,
            });
            // A fork's head remote must not supply the target repository's base.
            const remoteName = headContext.isCrossRepository ? "origin" : headContext.remoteName;
            // The writing policy (cached when the commit step resolved it) and the base branch's
            // template overlap the range read.
            const [rangeContext, policy] = yield* Effect.all(
              [
                gitCore.readRangeContext(cwd, baseBranch, { remoteName }),
                writing.pullRequestTemplates.pipe(
                  Effect.flatMap((followTemplate) =>
                    followTemplate
                      ? withChangeRequestTemplates(
                          (templates) =>
                            templates.withTemplate(writing.policy, {
                              cwd,
                              host: provider,
                              baseBranch,
                              remoteName,
                            }),
                          writing.policy,
                        )
                      : writing.policy,
                  ),
                ),
              ],
              { concurrency: 2 },
            );

            const generated = yield* textGeneration.generatePrContent({
              cwd,
              baseBranch,
              headBranch: headContext.headBranch,
              commitSummary: limitContext(rangeContext.commitSummary, 20_000),
              diffSummary: limitContext(rangeContext.diffSummary, 20_000),
              diffPatch: limitContext(rangeContext.diffPatch, 60_000),
              modelSelection: writing.modelSelection,
              policy,
            });
            return {
              title: options.title ?? generated.title,
              body: options.body ?? generated.body,
            };
          });
    const body = appendClosingIssueReferences(content.body, linkedIssueNumbers);

    const bodyFile = path.join(tempDir, `ryco-pr-body-${process.pid}-${randomUUID()}.md`);
    yield* fileSystem
      .writeFileString(bodyFile, body)
      .pipe(
        Effect.mapError((cause) =>
          gitManagerError("runPrStep", "Failed to write pull request body temp file.", cause),
        ),
      );
    yield* emit({
      kind: "phase_started",
      phase: "pr",
      label: `Creating ${terms.singular}...`,
    });
    yield* provider
      .createChangeRequest({
        cwd,
        baseRefName: baseBranch,
        headSelector: headContext.preferredHeadSelector,
        title: content.title,
        bodyFile,
        ...(options.draft === true ? { draft: true } : {}),
      })
      .pipe(Effect.ensuring(fileSystem.remove(bodyFile).pipe(Effect.catch(() => Effect.void))));

    const created = yield* findOpenPr(cwd, headContext);
    if (!created) {
      return {
        status: "created" as const,
        baseBranch,
        headBranch: headContext.headBranch,
        title: content.title,
      };
    }

    return {
      status: "created" as const,
      url: created.url,
      number: created.number,
      baseBranch: created.baseRefName,
      headBranch: created.headRefName,
      title: created.title,
    };
  });

  const localStatus: GitManagerShape["localStatus"] = Effect.fn("localStatus")(function* (input) {
    const cacheKey = yield* normalizeStatusCacheKey(input.cwd);
    return yield* Cache.get(localStatusResultCache, cacheKey);
  });
  const refreshRemoteTrackingRefsForKey = Effect.fn("refreshRemoteTrackingRefs")(function* (
    cacheKey: string,
  ) {
    // Shared per repository and remote; only a successful fetch can move the
    // tracking refs a cached remote status was computed from.
    const fetched = yield* gitCore.refreshStatusUpstream(cacheKey);
    if (fetched) {
      statusFetchGenerations.bump(cacheKey);
      yield* Cache.invalidate(remoteStatusResultCache, cacheKey);
    }
    return fetched;
  });
  const refreshRemoteTrackingRefs: GitManagerShape["refreshRemoteTrackingRefs"] = (cwd) =>
    normalizeStatusCacheKey(cwd).pipe(Effect.flatMap(refreshRemoteTrackingRefsForKey));
  const remoteStatus: GitManagerShape["remoteStatus"] = Effect.fn("remoteStatus")(
    function* (input, options) {
      const cacheKey = yield* normalizeStatusCacheKey(input.cwd);
      if (options?.fetch) {
        yield* refreshRemoteTrackingRefsForKey(cacheKey);
      }
      return yield* Cache.get(remoteStatusResultCache, cacheKey);
    },
  );
  const status: GitManagerShape["status"] = Effect.fn("status")(function* (input) {
    const cacheKey = yield* normalizeStatusCacheKey(input.cwd);
    const local = yield* Cache.get(localStatusResultCache, cacheKey);
    const remote = yield* remoteStatus({ cwd: cacheKey }, { fetch: true });
    return mergeGitStatusParts(local, remote);
  });

  const refSummaryCache = yield* Cache.makeWith(
    (key: string) => readRefSummary(key.slice(0, key.indexOf("\u0000"))),
    {
      capacity: STATUS_RESULT_CACHE_CAPACITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? REMOTE_STATUS_RESULT_CACHE_TTL : Duration.zero),
    },
  );
  const refSummaryKeysByCwd = new Map<string, string>();

  const readRefSummary = Effect.fn("readRefSummary")(function* (cwd: string) {
    const head = yield* readCheckoutHead(cwd);
    const branch =
      head !== null
        ? head.branch
        : yield* gitCore
            .execute({
              operation: "GitManager.refSummary.head",
              cwd,
              args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
              allowNonZeroExit: true,
              readOnly: true,
              timeoutMs: 5_000,
            })
            .pipe(
              Effect.map((result) =>
                result.exitCode === 0 && result.stdout.trim().length > 0
                  ? result.stdout.trim()
                  : null,
              ),
            );
    const config = yield* gitCore.readConfigSnapshot(cwd).pipe(
      Effect.map(Option.some),
      Effect.catchIf(isNotGitRepositoryError, () => Effect.succeed(Option.none())),
    );
    if (Option.isNone(config)) {
      return {
        isRepo: false,
        refName: null,
        isDefaultRef: false,
        hasPrimaryRemote: false,
        hasUpstream: false,
        sourceControlProvider: null,
        pr: null,
      } satisfies VcsRefSummary;
    }
    const readConfig = config.value.get;
    const upstreamRemote = branch === null ? null : readConfig(`branch.${branch}.remote`);
    const upstreamMerge = branch === null ? null : readConfig(`branch.${branch}.merge`);
    const upstreamBranch = upstreamMerge?.replace(/^refs\/heads\//, "") ?? null;
    const upstreamRef =
      upstreamRemote && upstreamBranch
        ? upstreamRemote === "."
          ? upstreamBranch
          : `${upstreamRemote}/${upstreamBranch}`
        : null;
    const originDefaultBranch =
      head !== null
        ? head.originDefaultBranch
        : yield* gitCore
            .execute({
              operation: "GitManager.refSummary.defaultRef",
              cwd,
              args: ["symbolic-ref", "refs/remotes/origin/HEAD"],
              allowNonZeroExit: true,
              readOnly: true,
              timeoutMs: 5_000,
            })
            .pipe(
              Effect.map((result) =>
                result.exitCode === 0
                  ? result.stdout.trim().replace(/^refs\/remotes\/origin\//, "") || null
                  : null,
              ),
            );
    const isDefaultRef =
      branch !== null &&
      (branch === originDefaultBranch ||
        (originDefaultBranch === null && (branch === "main" || branch === "master")));
    const hostingProvider = yield* resolveHostingProvider(cwd, branch);

    // Gated exactly as the full remote status's change request: a published
    // branch (an unpublished one only shares a name with someone else's, and
    // asking the forge about it is wasted) on a host the provider registry
    // recognizes, which includes self-hosted forges the remote URL alone does not.
    const latest =
      branch === null
        ? null
        : yield* Effect.gen(function* () {
            if ((yield* probeBranchPublished(cwd, branch, upstreamRef)) === false) return null;
            if ((yield* sourceControlProvider(cwd)).kind === "unknown") return null;
            return yield* findLatestPr(cwd, {
              branch,
              upstreamRef,
              isDefaultBranch: isDefaultRef,
            });
          }).pipe(Effect.catch(() => Effect.succeed(null)));
    const match = latest?.match ?? null;

    return {
      isRepo: true,
      refName: branch,
      isDefaultRef,
      hasPrimaryRemote: config.value.remoteNames.includes("origin"),
      hasUpstream: upstreamRef !== null,
      sourceControlProvider: hostingProvider,
      // On the default branch, only surface open change requests.
      pr: match === null || (isDefaultRef && match.state !== "open") ? null : toStatusPr(match),
      ...(latest?.servedWhilePaused ? { prServedWhilePaused: true } : {}),
    } satisfies VcsRefSummary;
  });

  const refSummary: GitManagerShape["refSummary"] = Effect.fn("refSummary")(function* (cwd) {
    const cacheKey = yield* normalizeStatusCacheKey(cwd);
    // Keyed by the branch read from disk, so a checkout switch misses at once.
    const head = yield* readCheckoutHead(cacheKey);
    const key = `${cacheKey}\u0000${head?.branch ?? ""}`;
    refSummaryKeysByCwd.delete(cacheKey);
    refSummaryKeysByCwd.set(cacheKey, key);
    if (refSummaryKeysByCwd.size > STATUS_RESULT_CACHE_CAPACITY) {
      const oldest = refSummaryKeysByCwd.entries().next().value;
      if (oldest !== undefined) {
        refSummaryKeysByCwd.delete(oldest[0]);
        // The summary cached under it could no longer be invalidated through its checkout.
        yield* Cache.invalidate(refSummaryCache, oldest[1]);
      }
    }
    return yield* Cache.get(refSummaryCache, key);
  });

  const indexedPullRequestStates: GitManagerShape["indexedPullRequestStates"] = (cwd) =>
    resolvePullRequestIndexTarget(cwd).pipe(
      Effect.flatMap((target) =>
        target === null ? Effect.succeed([]) : pullRequestIndex.peek(target.repository),
      ),
      Effect.map((listings) => {
        const states = new Map<number, IndexedPullRequestState>();
        for (const listing of listings) {
          for (const item of listing.items) {
            states.set(item.number, { state: item.state, isDraft: item.isDraft ?? null });
          }
        }
        return states;
      }),
    );

  const invalidateRefSummary = (cacheKey: string) =>
    Effect.suspend(() => {
      const key = refSummaryKeysByCwd.get(cacheKey);
      refSummaryKeysByCwd.delete(cacheKey);
      return key === undefined ? Effect.void : Cache.invalidate(refSummaryCache, key);
    });
  const invalidateLocalStatus: GitManagerShape["invalidateLocalStatus"] = Effect.fn(
    "invalidateLocalStatus",
  )(function* (cwd) {
    yield* invalidateLocalStatusResultCache(cwd);
    // A refresh follows a git action or agent turn, which may have moved refs.
    yield* gitCore.invalidateRefListing(cwd);
  });
  // An explicit remote refresh (after a git action, agent turn or poll) must
  // see change requests created meanwhile, so it also drops the repository's index.
  const invalidateRemoteStatus: GitManagerShape["invalidateRemoteStatus"] = Effect.fn(
    "invalidateRemoteStatus",
  )(function* (cwd, options) {
    const cacheKey = yield* normalizeStatusCacheKey(cwd);
    yield* Effect.all(
      [
        Cache.invalidate(remoteStatusResultCache, cacheKey),
        invalidateRefSummary(cacheKey),
        invalidatePullRequestIndex(cacheKey, options),
      ],
      { discard: true },
    );
  });
  const invalidateStatus: GitManagerShape["invalidateStatus"] = Effect.fn("invalidateStatus")(
    function* (cwd) {
      const cacheKey = yield* normalizeStatusCacheKey(cwd);
      forgetLocalStatusDetails(cacheKey);
      yield* Effect.all(
        [
          Cache.invalidate(localStatusResultCache, cacheKey),
          Cache.invalidate(remoteStatusResultCache, cacheKey),
          invalidateRefSummary(cacheKey),
          invalidatePullRequestIndex(cacheKey),
          gitCore.invalidateRefListing(cwd),
        ],
        { discard: true },
      );
    },
  );

  const resolvePullRequest: GitManagerShape["resolvePullRequest"] = Effect.fn("resolvePullRequest")(
    function* (input) {
      const pullRequest = yield* (yield* sourceControlProvider(input.cwd))
        .getChangeRequest({
          cwd: input.cwd,
          reference: normalizePullRequestReference(input.reference),
        })
        .pipe(Effect.map((resolved) => toResolvedPullRequest(resolved)));

      return { pullRequest };
    },
  );

  const preparePullRequestThread: GitManagerShape["preparePullRequestThread"] = Effect.fn(
    "preparePullRequestThread",
  )(function* (input, options) {
    return yield* Effect.gen(function* () {
      const normalizedReference = normalizePullRequestReference(input.reference);
      const rootWorktreePath = yield* canonicalizeExistingPath(input.cwd);
      const snapshot = options?.preferencesSnapshot;
      const project = snapshot
        ? snapshot.project
        : Option.isSome(projectQueries)
          ? yield* (
              input.projectId
                ? projectQueries.value.getProjectShellById(input.projectId)
                : projectQueries.value.getActiveProjectByWorkspaceRoot(rootWorktreePath)
            ).pipe(
              Effect.map(Option.getOrNull),
              Effect.mapError((cause) =>
                gitManagerError(
                  "preparePullRequestThread",
                  "Failed to load project preferences.",
                  cause,
                ),
              ),
            )
          : null;
      if (input.projectId && (!project || project.id !== input.projectId))
        return yield* gitManagerError(
          "preparePullRequestThread",
          "Requested project is unavailable.",
        );
      if (project) {
        const canonicalProjectRoot = yield* fileSystem
          .realPath(project.workspaceRoot)
          .pipe(
            Effect.mapError((cause) =>
              gitManagerError(
                "preparePullRequestThread",
                "Project workspace is unavailable.",
                cause,
              ),
            ),
          );
        if (canonicalProjectRoot !== rootWorktreePath)
          return yield* gitManagerError(
            "preparePullRequestThread",
            "PR checkout does not match the selected project's workspace.",
          );
      }
      const pullRequestSummary = yield* (yield* sourceControlProvider(input.cwd)).getChangeRequest({
        cwd: input.cwd,
        reference: normalizedReference,
      });
      const pullRequest = toResolvedPullRequest(pullRequestSummary);

      if (input.mode === "local") {
        yield* (yield* sourceControlProvider(input.cwd)).checkoutChangeRequest({
          cwd: input.cwd,
          reference: normalizedReference,
          force: true,
        });
        const details = yield* gitCore.statusDetails(input.cwd);
        yield* configurePullRequestHeadUpstream(
          input.cwd,
          {
            ...pullRequest,
            ...toPullRequestHeadRemoteInfo(pullRequestSummary),
          },
          details.branch ?? pullRequest.headBranch,
        );
        return {
          pullRequest,
          branch: details.branch ?? pullRequest.headBranch,
          worktreePath: null,
        };
      }

      const settings =
        snapshot?.settings ??
        input.settingsSnapshot ??
        (yield* serverSettingsService.getSettings.pipe(
          Effect.mapError((cause) =>
            gitManagerError("preparePullRequestThread", "Failed to get server settings.", cause),
          ),
        ));
      const effective = resolveProjectPreferences({ settings, ...(project ? { project } : {}) });
      const maybeRunSetupScript = (worktreePath: string) => {
        if (!input.threadId || !effective.runSetupScript.value) return Effect.void;
        return projectSetupScriptRunner
          .runForThread({
            threadId: input.threadId,
            ...(project ? { projectId: project.id } : {}),
            projectCwd: input.cwd,
            worktreePath,
          })
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning(
                `GitManager.preparePullRequestThread: failed to launch worktree setup script for thread ${input.threadId} in ${worktreePath}: ${error.message}`,
              ).pipe(Effect.asVoid),
            ),
          );
      };

      const ensureExistingWorktreeUpstream = Effect.fn("ensureExistingWorktreeUpstream")(function* (
        worktreePath: string,
      ) {
        yield* gitCore.assertWorktreeSetupComplete(worktreePath);
        const details = yield* gitCore.statusDetails(worktreePath);
        yield* configurePullRequestHeadUpstream(
          worktreePath,
          {
            ...pullRequest,
            ...toPullRequestHeadRemoteInfo(pullRequestSummary),
          },
          details.branch ?? pullRequest.headBranch,
        );
      });

      const pullRequestWithRemoteInfo = {
        ...pullRequest,
        ...toPullRequestHeadRemoteInfo(pullRequestSummary),
      } as const;
      const worktreeBranchPrefix = effective.worktreeBranchPrefix.value;
      const legacyPullRequestBranch = resolvePullRequestWorktreeLocalBranchName(
        pullRequestWithRemoteInfo,
        "ryco",
      );
      const preferredPullRequestBranch = resolvePullRequestWorktreeLocalBranchName(
        pullRequestWithRemoteInfo,
        worktreeBranchPrefix,
      );
      const localRefs = yield* gitCore.listRefs({ cwd: input.cwd });
      const localPullRequestBranch = localRefs.refs.some(
        (branch) => !branch.isRemote && branch.name === preferredPullRequestBranch,
      )
        ? preferredPullRequestBranch
        : localRefs.refs.some(
              (branch) => !branch.isRemote && branch.name === legacyPullRequestBranch,
            )
          ? legacyPullRequestBranch
          : preferredPullRequestBranch;

      const findLocalHeadBranch = Effect.fn("findLocalHeadBranch")(function* (cwd: string) {
        const result = yield* gitCore.listRefs({ cwd });
        const localBranch = result.refs.find(
          (branch) => !branch.isRemote && branch.name === localPullRequestBranch,
        );
        if (localBranch) {
          return localBranch;
        }
        if (localPullRequestBranch === pullRequest.headBranch) {
          return null;
        }

        for (const branch of result.refs) {
          if (branch.isRemote || branch.name !== pullRequest.headBranch || !branch.worktreePath) {
            continue;
          }

          const worktreePath = yield* canonicalizeExistingPath(branch.worktreePath);
          if (worktreePath !== rootWorktreePath) {
            return branch;
          }
        }

        return null;
      });

      const existingBranchBeforeFetch = yield* findLocalHeadBranch(input.cwd);
      const existingBranchBeforeFetchPath = existingBranchBeforeFetch?.worktreePath
        ? yield* canonicalizeExistingPath(existingBranchBeforeFetch.worktreePath)
        : null;
      if (
        existingBranchBeforeFetch?.worktreePath &&
        existingBranchBeforeFetchPath !== rootWorktreePath
      ) {
        yield* ensureExistingWorktreeUpstream(existingBranchBeforeFetch.worktreePath);
        return {
          pullRequest,
          branch: localPullRequestBranch,
          worktreePath: existingBranchBeforeFetch.worktreePath,
        };
      }
      if (existingBranchBeforeFetchPath === rootWorktreePath) {
        return yield* gitManagerError(
          "preparePullRequestThread",
          "This PR branch is already checked out in the main repo. Use Local, or switch the main repo off that branch before creating a worktree thread.",
        );
      }

      yield* materializePullRequestHeadBranch(
        input.cwd,
        pullRequestWithRemoteInfo,
        localPullRequestBranch,
      );

      const existingBranchAfterFetch = yield* findLocalHeadBranch(input.cwd);
      const existingBranchAfterFetchPath = existingBranchAfterFetch?.worktreePath
        ? yield* canonicalizeExistingPath(existingBranchAfterFetch.worktreePath)
        : null;
      if (
        existingBranchAfterFetch?.worktreePath &&
        existingBranchAfterFetchPath !== rootWorktreePath
      ) {
        yield* ensureExistingWorktreeUpstream(existingBranchAfterFetch.worktreePath);
        return {
          pullRequest,
          branch: localPullRequestBranch,
          worktreePath: existingBranchAfterFetch.worktreePath,
        };
      }
      if (existingBranchAfterFetchPath === rootWorktreePath) {
        return yield* gitManagerError(
          "preparePullRequestThread",
          "This PR branch is already checked out in the main repo. Use Local, or switch the main repo off that branch before creating a worktree thread.",
        );
      }

      const worktree = yield* gitCore.createWorktree({
        settingsSnapshot: settings,
        // Only a pull request known to be this repository's gets the declared local files.
        copyDeclaredIncludes: pullRequestWithRemoteInfo.isCrossRepository === false,
        projectId: project?.id,
        projectTitle: project?.title,
        initialName: pullRequest.title || localPullRequestBranch,
        cwd: input.cwd,
        refName: localPullRequestBranch,
        path: input.worktreesDir
          ? yield* allocateWorktreeCheckoutPath(
              input.worktreesDir,
              pullRequest.title || localPullRequestBranch,
            ).pipe(
              Effect.catch((cause) => gitManagerError("preparePullRequestThread", cause.message)),
            )
          : null,
      });
      yield* ensureExistingWorktreeUpstream(worktree.worktree.path);
      yield* maybeRunSetupScript(worktree.worktree.path);

      return {
        pullRequest,
        branch: worktree.worktree.refName,
        worktreePath: worktree.worktree.path,
        submoduleInitialization: worktree.submoduleInitialization,
      };
    }).pipe(restartWork.track, Effect.ensuring(invalidateStatus(input.cwd)));
  });

  const runFeatureBranchStep = Effect.fn("runFeatureBranchStep")(function* (
    writing: GitWriting,
    cwd: string,
    branch: string | null,
    commitMessage: string | undefined,
    selection: CommitSelection,
  ) {
    const suggestion = yield* resolveCommitAndBranchSuggestion({
      cwd,
      branch,
      ...(commitMessage ? { commitMessage } : {}),
      selection,
      includeBranch: true,
      writing,
    });
    if (!suggestion) {
      return yield* gitManagerError(
        "runFeatureBranchStep",
        "Cannot create a feature branch because there are no changes to commit.",
      );
    }

    const preferredBranch = suggestion.branch ?? sanitizeFeatureBranchName(suggestion.subject);
    const existingBranchNames = yield* gitCore.listLocalBranchNames(cwd);
    const resolvedBranch = resolveAutoFeatureBranchName(existingBranchNames, preferredBranch);

    yield* gitCore.createRef({ cwd, refName: resolvedBranch });
    yield* Effect.scoped(gitCore.switchRef({ cwd, refName: resolvedBranch }));

    return {
      branchStep: { status: "created" as const, name: resolvedBranch },
      resolvedCommitMessage: suggestion.commitMessage,
      resolvedCommitSuggestion: suggestion,
    };
  });

  const runStackedAction: GitManagerShape["runStackedAction"] = Effect.fn("runStackedAction")(
    function* (input, options) {
      const progress = createProgressEmitter(input, options);
      const currentPhase = yield* Ref.make<Option.Option<GitActionProgressPhase>>(Option.none());

      const runAction = Effect.fn("runStackedAction.runAction")(function* (): Effect.fn.Return<
        GitRunStackedActionResult,
        GitManagerServiceError
      > {
        const initialStatus = yield* gitCore.statusDetails(input.cwd);
        const wantsCommit = isCommitAction(input.action);
        const wantsPush =
          input.action === "push" ||
          input.action === "commit_push" ||
          input.action === "commit_push_pr" ||
          (input.action === "create_pr" &&
            (!initialStatus.hasUpstream || initialStatus.aheadCount > 0));
        const wantsPr = input.action === "create_pr" || input.action === "commit_push_pr";

        if (input.featureBranch && !wantsCommit) {
          return yield* gitManagerError(
            "runStackedAction",
            "Feature-branch checkout is only supported for commit actions.",
          );
        }
        if (input.stagedOnly && !wantsCommit) {
          return yield* gitManagerError(
            "runStackedAction",
            "Staged-only commits are only supported for commit actions.",
          );
        }
        const selection: CommitSelection = input.stagedOnly
          ? { stagedOnly: input.stagedOnly }
          : input.filePaths
            ? { filePaths: input.filePaths }
            : {};
        if (
          input.action === "create_pr" &&
          initialStatus.hasWorkingTreeChanges &&
          input.allowDirtyWorkingTree !== true
        ) {
          return yield* gitManagerError(
            "runStackedAction",
            "Commit local changes before creating a PR.",
          );
        }

        const phases: GitActionProgressPhase[] = [
          ...(input.featureBranch ? (["branch"] as const) : []),
          ...(wantsCommit ? (["commit"] as const) : []),
          ...(wantsPush ? (["push"] as const) : []),
          ...(wantsPr ? (["pr"] as const) : []),
        ];

        yield* progress.emit({
          kind: "action_started",
          phases,
        });

        if (!input.featureBranch && wantsPush && !initialStatus.branch) {
          return yield* gitManagerError("runStackedAction", "Cannot push from detached HEAD.");
        }
        if (!input.featureBranch && wantsPr && !initialStatus.branch) {
          return yield* gitManagerError(
            "runStackedAction",
            "Cannot create a pull request from detached HEAD.",
          );
        }

        let branchStep: { status: "created" | "skipped_not_requested"; name?: string };
        let commitMessageForStep = input.commitMessage;
        let preResolvedCommitSuggestion: CommitAndBranchSuggestion | undefined = undefined;

        const settings = yield* serverSettingsService.getSettings.pipe(
          Effect.mapError((cause) =>
            gitManagerError("runStackedAction", "Failed to get server settings.", cause),
          ),
        );
        // The checkout's project, looked up at most once per action: the writing policy and the
        // pull request template setting both read it.
        const checkoutProjectId = yield* Effect.cached(
          options?.checkoutProjectId ?? Effect.succeed(null),
        );
        const writing: GitWriting = {
          modelSelection: settings.textGenerationModelSelection,
          policy: yield* Effect.cached(
            resolveWritingPolicy(input.cwd, settings, checkoutProjectId),
          ),
          pullRequestTemplates: checkoutProjectId.pipe(
            Effect.map((projectId) =>
              resolveProjectPreferenceValue(settings, projectId, "pullRequestTemplates"),
            ),
          ),
        };

        if (input.featureBranch) {
          yield* Ref.set(currentPhase, Option.some("branch"));
          yield* progress.emit({
            kind: "phase_started",
            phase: "branch",
            label: "Preparing feature branch...",
          });
          const result = yield* runFeatureBranchStep(
            writing,
            input.cwd,
            initialStatus.branch,
            input.commitMessage,
            selection,
          );
          branchStep = result.branchStep;
          commitMessageForStep = result.resolvedCommitMessage;
          preResolvedCommitSuggestion = result.resolvedCommitSuggestion;
        } else {
          branchStep = { status: "skipped_not_requested" as const };
        }

        const currentBranch = branchStep.name ?? initialStatus.branch;
        const commitAction = isCommitAction(input.action) ? input.action : null;
        const changeRequestTerms = wantsPr
          ? yield* sourceControlProvider(input.cwd).pipe(
              Effect.map((provider) => getChangeRequestTerminologyForKind(provider.kind)),
              Effect.catch(() => Effect.succeed(getChangeRequestTerminologyForKind("unknown"))),
            )
          : null;

        const commit = commitAction
          ? yield* Ref.set(currentPhase, Option.some("commit")).pipe(
              Effect.flatMap(() =>
                runCommitStep(
                  writing,
                  input.cwd,
                  commitAction,
                  currentBranch,
                  commitMessageForStep,
                  preResolvedCommitSuggestion,
                  selection,
                  options?.progressReporter,
                  progress.actionId,
                ),
              ),
            )
          : { status: "skipped_not_requested" as const };

        const push = wantsPush
          ? yield* progress
              .emit({
                kind: "phase_started",
                phase: "push",
                label: "Pushing...",
              })
              .pipe(
                Effect.tap(() => Ref.set(currentPhase, Option.some("push"))),
                Effect.flatMap(() => gitCore.pushCurrentBranch(input.cwd, currentBranch)),
              )
          : { status: "skipped_not_requested" as const };

        // A push-only action skips the commit step, but post-push workflow
        // discovery still needs the exact pushed revision. Resolve HEAD after
        // a successful push so the client can match the workflow run and leave
        // the faster discovery cadence as soon as that run appears.
        const reportedCommit =
          push.status === "pushed" && !("commitSha" in commit)
            ? yield* gitCore
                .execute({
                  operation: "runStackedAction.revParsePushedHead",
                  cwd: input.cwd,
                  args: ["rev-parse", "HEAD"],
                })
                .pipe(
                  Effect.map((result) => result.stdout.trim()),
                  Effect.map((commitSha) =>
                    commitSha.length > 0 ? { ...commit, commitSha } : commit,
                  ),
                  Effect.catch(() => Effect.succeed(commit)),
                )
            : commit;

        const pr = wantsPr
          ? yield* progress
              .emit({
                kind: "phase_started",
                phase: "pr",
                label: `Preparing ${changeRequestTerms?.shortLabel ?? "PR"}...`,
              })
              .pipe(
                Effect.tap(() => Ref.set(currentPhase, Option.some("pr"))),
                Effect.flatMap(() =>
                  runPrStep(
                    writing,
                    input.cwd,
                    currentBranch,
                    input.linkedIssueNumbers,
                    progress.emit,
                    {
                      ...(input.prTitle !== undefined ? { title: input.prTitle } : {}),
                      ...(input.prBody !== undefined ? { body: input.prBody } : {}),
                      ...(input.prDraft === true ? { draft: true } : {}),
                    },
                  ),
                ),
              )
          : { status: "skipped_not_requested" as const };

        const toast = yield* buildCompletionToast(input.cwd, {
          action: input.action,
          branch: branchStep,
          commit: reportedCommit,
          push,
          pr,
        });

        const result = {
          action: input.action,
          branch: branchStep,
          commit: reportedCommit,
          push,
          pr,
          toast,
        };
        yield* progress.emit({
          kind: "action_finished",
          result,
        });
        return result;
      });

      return yield* runAction().pipe(
        Effect.ensuring(invalidateStatus(input.cwd)),
        Effect.tapError((error) =>
          Effect.flatMap(Ref.get(currentPhase), (phase) =>
            progress.emit({
              kind: "action_failed",
              phase: Option.getOrNull(phase),
              message: error.message,
            }),
          ),
        ),
      );
    },
  );

  return {
    localStatus,
    remoteStatus,
    status,
    invalidateLocalStatus,
    invalidateRemoteStatus,
    refSummary,
    refreshRemoteTrackingRefs,
    indexedPullRequestStates,
    indexedChangeRequests,
    cachedRepositoryList,
    cachedInvolvedList,
    invalidateRepositoryLists,
    invalidateStatus,
    resolvePullRequest,
    preparePullRequestThread,
    runStackedAction,
    listChangeRequestTemplates,
  } satisfies GitManagerShape;
});

export const layer = Layer.effect(GitManager, makeGitManager());
