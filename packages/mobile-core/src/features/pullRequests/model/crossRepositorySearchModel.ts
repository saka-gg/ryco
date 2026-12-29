import {
  crossRepositoryHostAliases,
  mergeCrossRepositoryChangeRequests,
  planCrossRepositoryReads,
  resolveCrossRepositoryCheckoutKey,
  searchChangeRequests,
  type CrossRepositoryAnswer,
  type CrossRepositoryCheckout,
  type CrossRepositoryReadTarget,
  type CrossRepositoryRowBase,
} from "@ryco/client-runtime/state/pull-request-review";
import type { EnvironmentId, ProjectId, ServerConfig } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";
import {
  changeRequestRepositoryKey,
  checkoutRepositoryKey,
  repositoryKeyWithoutPort,
} from "@ryco/shared/git";
import { isChatProject } from "@ryco/shared/projectKind";

import { nodeRoleAllows } from "../../../connection/nodeRoleAccess.ts";
import type { InvolvedPullRequestPage } from "../pullRequestReads.ts";
import type { InboxEnvironment } from "../../chats/model/inboxModel.ts";
import type { PullRequestRepositoryProject } from "./pullRequestRepositoriesModel.ts";
import {
  PULL_REQUEST_SEARCH_LIMIT,
  pullRequestSearchResult,
  type PullRequestSearch,
  type PullRequestSearchResult,
} from "./pullRequestSearchModel.ts";

interface SearchCheckout extends CrossRepositoryCheckout {
  readonly repositoryKey: string;
  readonly projectId: ProjectId;
  readonly machine: string;
}

export interface CrossRepositorySearchPlan {
  readonly targets: ReadonlyArray<CrossRepositoryReadTarget>;
  readonly checkouts: ReadonlyArray<SearchCheckout>;
  readonly excluded: ReadonlyArray<string>;
}

/** Reuse the web planner without opening sessions or asking an older node for a new RPC. */
export function planPullRequestSearch(
  projects: ReadonlyArray<PullRequestRepositoryProject>,
  environments: ReadonlyArray<InboxEnvironment>,
  capable: ReadonlySet<EnvironmentId>,
): CrossRepositorySearchPlan {
  const machines = new Map(environments.map((machine) => [machine.environmentId, machine]));
  const checkouts: SearchCheckout[] = [];
  const excluded = new Set<EnvironmentId>();
  for (const project of projects) {
    const { environmentId, cwd, repositoryIdentity: repo } = project;
    const machine = machines.get(environmentId);
    if (!machine || !repo || isChatProject(project)) continue;
    const repositoryKey = checkoutRepositoryKey(repo.locator?.remoteUrl);
    if (!repositoryKey) continue;
    if (
      machine.connectionState !== "connected" ||
      machine.stale ||
      !machine.shellCurrent ||
      !capable.has(environmentId) ||
      !machine.role ||
      !nodeRoleAllows(machine.role, WS_METHODS.sourceControlListInvolvedChangeRequests)
    ) {
      excluded.add(environmentId);
      continue;
    }
    checkouts.push({
      environmentId,
      cwd,
      repositoryKey,
      projectId: project.id,
      machine: machine.label,
      provider: repo.provider ?? null,
      representative: repo.rootPath === cwd,
    });
  }
  return {
    targets: planCrossRepositoryReads({
      checkouts,
      capableEnvironments: capable,
      preferredEnvironmentId: null,
    }),
    checkouts,
    excluded: [...excluded].map((id) => machines.get(id)?.label ?? id),
  };
}

/** The machines whose node can list pull requests across repositories. */
export function crossRepositoryMachines(
  environments: ReadonlyArray<InboxEnvironment>,
  configs: ReadonlyMap<EnvironmentId, ServerConfig>,
): ReadonlySet<EnvironmentId> {
  return new Set(
    environments
      .map((machine) => machine.environmentId)
      .filter(
        (id) => configs.get(id)?.environment.capabilities.crossRepositoryChangeRequests === true,
      ),
  );
}

/** An unfinished answer is asked for again after these waits, then left alone. */
export const CROSS_REPOSITORY_RETRY_AFTER_MS = [5_000, 10_000, 20_000] as const;

/** Whether a node still asks one of its hosts. */
export const isUnfinishedInvolvedPage = (page: InvolvedPullRequestPage | null): boolean =>
  page?.sources.some((source) => source.status === "loading") === true;

export interface CrossRepositorySearchRead {
  /** Only a response for this shell. A failed refresh can still leave earlier results. */
  readonly data: InvolvedPullRequestPage | null;
  readonly fetching: boolean;
  readonly failed: boolean;
  readonly exhausted: boolean;
}

export interface CrossRepositorySearch extends PullRequestSearch {
  readonly partial: boolean;
  readonly notices: ReadonlyArray<string>;
}

/** Aggregate settled sources immediately. A partial response is never proof of absence. */
export function indexCrossRepositorySearch(
  plan: CrossRepositorySearchPlan,
  reads: ReadonlyArray<CrossRepositorySearchRead | undefined>,
) {
  const answers: CrossRepositoryAnswer[] = [];
  const notices: string[] = [];
  let retainedAt = Number.POSITIVE_INFINITY;
  if (plan.excluded.length > 0) {
    const shown = plan.excluded.slice(0, 3).join(", ");
    const extra = plan.excluded.length > 3 ? ` and ${plan.excluded.length - 3} more` : "";
    notices.push(`Couldn’t search ${shown}${extra}.`);
  }
  let loading = false,
    failed = false,
    paused = false,
    limited = false,
    exhausted = false;
  plan.targets.forEach((target, index) => {
    const read = reads[index];
    limited ||= target.omittedCwds > 0;
    loading ||= !read || read.fetching;
    failed ||= read?.failed === true;
    if (!read?.data) return;
    const { data } = read;
    if (data.retained || read.failed) retainedAt = Math.min(retainedAt, data.oldestReadAt);
    answers.push({ environmentId: target.environmentId, result: data });
    const skipped = new Set(data.skippedCwds);
    limited ||=
      data.truncated || target.groups.some((group) => group.cwds.every((cwd) => skipped.has(cwd)));
    for (const source of data.sources) {
      limited ||= source.truncated || (source.skippedRows ?? 0) > 0;
      paused ||= source.status === "paused";
      failed ||= source.status === "failed";
      if (source.status === "loading" && !read.failed) {
        exhausted ||= read.exhausted;
        loading ||= !read.exhausted;
      }
    }
  });
  if (failed) notices.push("Some sources failed to refresh.");
  if (Number.isFinite(retainedAt))
    notices.push(`Includes results from ${new Date(retainedAt).toLocaleString()}.`);
  if (paused) notices.push("A host paused requests. Try again later.");
  if (exhausted) notices.push("Some sources are still loading. Refresh to check again.");
  if (limited) notices.push("Some repositories or results were skipped or truncated.");

  const aliases = crossRepositoryHostAliases(answers);
  const checkouts = new Map<string, SearchCheckout>();
  const checkoutKey = (environmentId: EnvironmentId, key: string) => `${environmentId}\u0000${key}`;
  for (const checkout of plan.checkouts) {
    const repository = resolveCrossRepositoryCheckoutKey(
      checkout.repositoryKey,
      aliases.get(checkout.environmentId),
    );
    const key = checkoutKey(checkout.environmentId, repository);
    if (checkout.representative || !checkouts.has(key)) checkouts.set(key, checkout);
  }
  const rows = [...mergeCrossRepositoryChangeRequests(answers).values()];
  const byRow = new Map<CrossRepositoryRowBase, SearchCheckout>();
  for (const row of rows) {
    // Host searches may return repositories with no checkout on the reporting account.
    // Never open those through an unrelated login on another machine.
    const repository = repositoryKeyWithoutPort(row.repositoryKey);
    for (const id of row.reportedBy) {
      const checkout = checkouts.get(checkoutKey(id, repository));
      if (checkout) {
        byRow.set(row, checkout);
        break;
      }
    }
  }
  const unavailable =
    plan.targets.length === 0 ? "No connected machine can search these repositories." : null;
  return { rows, byRow, notices, loading, unavailable };
}

/** Search text changes much more often than node answers or checkout identities. */
export function searchCrossRepositoryIndex(
  query: string,
  index: ReturnType<typeof indexCrossRepositorySearch>,
): CrossRepositorySearch {
  const { rows, byRow, loading, unavailable } = index;
  const notices = [...index.notices];
  const link = changeRequestRepositoryKey(query);
  const wanted = link === null ? null : repositoryKeyWithoutPort(link);
  const matches = searchChangeRequests(
    wanted === null
      ? rows
      : rows.filter((row) => repositoryKeyWithoutPort(row.repositoryKey) === wanted),
    query,
  );
  const results: PullRequestSearchResult[] = [];
  let hidden = 0;
  for (const row of matches) {
    const checkout = byRow.get(row);
    if (!checkout) {
      hidden += 1;
      continue;
    }
    if (results.length >= PULL_REQUEST_SEARCH_LIMIT) {
      notices.push(
        `Showing the first ${PULL_REQUEST_SEARCH_LIMIT} matches. Refine your search to see others.`,
      );
      break;
    }
    const label = [
      row.repositoryLabel,
      row.viewerLogin ? `@${row.viewerLogin}` : null,
      checkout.machine,
    ]
      .filter(Boolean)
      .join(" · ");
    results.push(
      pullRequestSearchResult(row, {
        label,
        environmentId: checkout.environmentId,
        projectId: checkout.projectId,
      }),
    );
  }
  if (hidden > 0)
    notices.push(
      `${hidden} ${hidden === 1 ? "match has" : "matches have"} no checkout on the reporting machine.`,
    );
  return {
    results,
    loading,
    unavailable,
    notices,
    partial: loading || notices.length > 0 || unavailable !== null,
  };
}

/** One node's answer as the index takes it, `attempt` being the retries it has had. */
export function crossRepositorySearchRead(
  read: {
    readonly data: InvolvedPullRequestPage | null;
    readonly fromCurrentSession: boolean;
    readonly isFetching: boolean;
    readonly error: Error | null;
  },
  attempt: number,
): CrossRepositorySearchRead {
  const data = read.fromCurrentSession ? read.data : null;
  return {
    data,
    fetching: read.isFetching || (!data && !read.error),
    failed: !!read.error,
    exhausted: attempt >= CROSS_REPOSITORY_RETRY_AFTER_MS.length && !read.isFetching,
  };
}

/** What the scope says over its results, and whether they can be asked for again now. */
export function crossRepositorySearchNotice(
  answer: CrossRepositorySearch,
  hasTargets: boolean,
): { readonly message: string; readonly actionLabel: string | null } {
  return {
    message: [
      answer.unavailable ??
        "Pull requests you wrote or were asked to review on connected machines.",
      ...answer.notices,
    ].join(" "),
    actionLabel: hasTargets && !answer.loading ? "Refresh" : null,
  };
}
