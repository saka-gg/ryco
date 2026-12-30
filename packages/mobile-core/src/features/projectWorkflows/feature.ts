import { i18n } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { mobileProjectWorkflowsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectWorkflows";
import { describeWorkflowRerunError } from "@ryco/client-runtime/state/pull-request-review";
import { WS_METHODS } from "@ryco/contracts/rpc";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { derived } from "../../bridge/source.ts";
import { runWithRetry } from "../../persistence/mobileQueryCache.ts";
import type { PhoneCore } from "../../runtime.ts";
import { explorerResource, type ExplorerCheckout } from "../projectExplorer/resource.ts";
import {
  buildWorkflowRerunInput,
  type WorkflowRerunTarget,
} from "../sourceControl/workflowRerun.ts";
import { projectWorkflowsContract } from "./contract.ts";
import {
  WORKFLOW_RUN_LIST_LIMIT,
  WORKFLOW_RUN_POLL_MS,
  canRerunFailedJobs,
  deriveWorkflowLog,
  findWorkflowRun,
  isWorkflowRunActive,
  normalizeRunId,
  workflowJobRow,
  workflowJobRows,
  workflowRunRow,
  workflowRunRows,
  type WorkflowJobRow,
  type WorkflowRunRow,
  type WorkflowStepRow,
  type WorkflowStateView,
} from "./model.ts";

type Topics = (typeof projectWorkflowsContract)["topics"];
type DetailParams = Topics["detail"]["params"]["Type"];
type Rerun = (typeof projectWorkflowsContract)["commands"]["rerun"];
const fail = failureOf(projectWorkflowsContract.commands.rerun);
const text = () => i18n.translator(i18n.getSnapshot(), mobileProjectWorkflowsMessages);
type Words = ReturnType<typeof text>;
const format = () => localeFormatters(i18n.getSnapshot().selection);

function status(
  name: string,
  row: { status: WorkflowStateView; duration: string | null },
  t: Words,
) {
  return {
    overall: row.status.overall,
    status: row.status.label,
    duration: row.duration,
    accessibilityLabel: t("row.label", { name, status: row.status.label }),
  };
}

function summary(row: WorkflowRunRow, t: Words) {
  return {
    id: row.runId,
    workflowName: row.workflowName,
    title: row.title,
    branch: row.branch,
    shortSha: row.shortSha,
    age: row.atMs === null ? null : format().relativeTime(row.atMs, Date.now()),
    ...status(row.workflowName, row, t),
  };
}

function runLink(row: WorkflowRunRow, t: Words) {
  try {
    const url = new URL(row.url);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password)
      return null;
    return { url: url.href, label: t("run.open", { host: row.hostName }) };
  } catch {
    return null;
  }
}

function stepItem(step: WorkflowStepRow, t: Words) {
  return { id: step.key, name: step.name, ...status(step.name, step, t) };
}

function jobItem(job: WorkflowJobRow, t: Words, canReadLog: boolean, canRerun: boolean) {
  return {
    id: job.jobId,
    name: job.name,
    ...status(job.name, job, t),
    steps: job.steps.map((step) => stepItem(step, t)),
    log: canReadLog ? t("log.open") : null,
    rerun: canRerun && job.canRerun ? t("rerun.job") : null,
  };
}

// The list and run summary share one read, bounded to ten seconds by the Actions resource.
function recent(target: ExplorerCheckout, attempt: number) {
  const { client, cwd } = target;
  return target.list(String(attempt), async () => {
    const result = await runWithRetry(() =>
      client.sourceControl.listWorkflowRuns({ cwd, limit: WORKFLOW_RUN_LIST_LIMIT }),
    );
    return result.runs;
  });
}

async function detail(target: ExplorerCheckout, { runId, attempt }: DetailParams) {
  if (!normalizeRunId(runId)) throw new Error();
  const { client, cwd, allows } = target;
  // The job list remains useful when a deep link is older than the latest 20 runs.
  const [recentRuns, result] = await Promise.allSettled([
    allows(WS_METHODS.sourceControlListWorkflowRuns)
      ? recent(target, attempt)
      : Promise.resolve([]),
    runWithRetry(() => client.sourceControl.getWorkflowRunJobs({ cwd, runId })),
  ]);
  const run = recentRuns.status === "fulfilled" ? findWorkflowRun(recentRuns.value, runId) : null;
  if (result.status === "rejected" && run === null) throw result.reason;
  if (result.status === "fulfilled" && result.value.runId !== runId) throw new Error();
  return {
    run,
    jobs: result.status === "fulfilled" ? result.value.jobs : null,
    canReadLog: allows(WS_METHODS.sourceControlGetWorkflowJobLog),
  };
}
type Detail = Awaited<ReturnType<typeof detail>>;

function rerunTarget(value: Detail, jobId: string | null): WorkflowRerunTarget {
  if (jobId === null && canRerunFailedJobs(value.run)) return { target: "failed-jobs" };
  const job = value.jobs?.find((candidate) => candidate.jobId === jobId);
  if (job && workflowJobRow(job).canRerun)
    return { target: "job", jobId: job.jobId, jobName: job.name };
  throw fail("failed", text()("rerun.changed"));
}

function rerunError(cause: unknown) {
  const t = text();
  switch (describeWorkflowRerunError(cause).tone) {
    case "permission-denied":
      return t("rerun.denied");
    case "not-rerunnable":
      return t("rerun.unavailable");
    default:
      return t("rerun.failed");
  }
}

export function projectWorkflowsFeature(core: PhoneCore): Feature {
  const resource = explorerResource(core, "actions");
  return implementFeature(projectWorkflowsContract, {
    topics: {
      list: (params) => {
        const reader = resource.open(params, {
          kind: "list",
          methods: [WS_METHODS.sourceControlListWorkflowRuns],
          load: (target) => recent(target, params.attempt),
          pollMs: (runs) =>
            runs.some((run) => isWorkflowRunActive(run, null)) ? WORKFLOW_RUN_POLL_MS : null,
        });
        return {
          subscribe: reader.subscribe,
          read: () => {
            const { value, loading, problem } = reader.read();
            const t = text();
            const empty = value?.length === 0 && !problem && !loading;
            return {
              state: {
                loading: loading && !value,
                refreshing: loading && !!value,
                problem,
                empty: empty ? t("runs.empty") : null,
                emptyDetail: empty ? t("runs.emptyDetail") : null,
              },
              lists: { runs: workflowRunRows(value ?? [], t).map((row) => summary(row, t)) },
            };
          },
        };
      },
      detail: (params) => {
        const visibleJobs = derived(
          ({ value, t, canRerun }: { value: Detail | null; t: Words; canRerun: boolean }) =>
            workflowJobRows(value?.jobs ?? [], t).map((job) =>
              jobItem(job, t, value?.canReadLog === true, canRerun),
            ),
        );
        const reader = resource.open(params, {
          kind: "detail",
          methods: [WS_METHODS.sourceControlGetWorkflowRunJobs],
          load: (target) => detail(target, params),
          pollMs: ({ run, jobs }) => (isWorkflowRunActive(run, jobs) ? WORKFLOW_RUN_POLL_MS : null),
        });
        return {
          subscribe: reader.subscribe,
          read: () => {
            const { value, loading, problem, revision, busy, can } = reader.read();
            const t = text();
            const row = value?.run ? workflowRunRow(value.run, t) : null;
            const canRerun = can(WS_METHODS.sourceControlRerunWorkflow);
            const jobs = visibleJobs({ value, t, canRerun });
            return {
              state: {
                title: row?.workflowName ?? t("run.title"),
                loading: loading && !value,
                refreshing: loading && !!value,
                problem: problem ?? (value?.jobs === null ? t("run.jobsFailed") : null),
                empty: value?.jobs?.length === 0 && !problem && !loading ? t("run.empty") : null,
                run: row && summary(row, t),
                activity:
                  [row?.event, row?.actor && t("run.actor", { actor: row.actor })]
                    .filter(Boolean)
                    .join(" · ") || null,
                link: row && runLink(row, t),
                jobs: jobs.length ? t("run.jobs") : null,
                count: jobs.length ? format().number(jobs.length) : null,
                revision,
                rerunning: busy ? t("rerun.busy") : null,
                rerunFailed:
                  canRerun && canRerunFailedJobs(value?.run ?? null) ? t("rerun.failedJobs") : null,
              },
              lists: { jobs },
            };
          },
        };
      },
      log: (params) => {
        const { runId, jobId } = params;
        const reader = resource.open(params, {
          kind: "log",
          methods: [WS_METHODS.sourceControlGetWorkflowJobLog],
          load: async ({ client, cwd }) => {
            if (!normalizeRunId(runId) || !normalizeRunId(jobId)) throw new Error();
            const result = await client.sourceControl.getWorkflowJobLog({ cwd, runId, jobId });
            if (result.runId !== runId || result.jobId !== jobId) throw new Error();
            // Parse once per response. Workspace and language updates need no new line objects.
            const view = deriveWorkflowLog(result);
            return {
              lines: view.lines.map((line) => ({ id: line.key, text: line.text, tone: line.tone })),
              truncated: view.truncated,
              first: view.firstErrorIndex === null ? null : view.lines[view.firstErrorIndex]?.key,
            };
          },
        });
        return {
          subscribe: reader.subscribe,
          read: () => {
            const { value, loading, problem } = reader.read();
            const t = text();
            return {
              state: {
                loading,
                problem,
                empty: value?.lines.length === 0 && !problem && !loading ? t("log.empty") : null,
                done: t("log.done"),
                truncated: value?.truncated ? t("log.truncated") : null,
                firstError: value?.first ? { id: value.first, label: t("log.firstError") } : null,
              },
              lists: { lines: value?.lines ?? [] },
            };
          },
        };
      },
    },
    commands: {
      rerun: (payload) =>
        resource.write<DetailParams, Rerun["result"]["Type"], Detail>(
          payload,
          WS_METHODS.sourceControlRerunWorkflow,
          async ({ client, cwd }, { runId }, value) => {
            if (runId !== payload.runId) throw fail("failed", text()("rerun.changed"));
            const target = rerunTarget(value, payload.jobId);
            try {
              await client.sourceControl.rerunWorkflow(buildWorkflowRerunInput(cwd, runId, target));
            } catch (cause) {
              throw fail("failed", rerunError(cause));
            }
            const t = text();
            return {
              notice:
                target.target === "job"
                  ? t("rerun.jobSent", { job: target.jobName })
                  : t("rerun.failedJobsSent"),
            };
          },
          text()("rerun.failed"),
          "detail",
        ),
    },
  });
}
