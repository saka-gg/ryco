import type { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import type { Translator } from "~/i18n";
import { errorMessage } from "~/lib/errorMessage";
/**
 * Re-run requests in words: what a toast says when GitHub accepts a re-run,
 * and what it says when it refuses (permissions, a run that is still going,
 * or one that cannot be re-run any more). Mirrors the classification the
 * project explorer's workflow list uses, phrased for one quiet toast line.
 */

export type ChecksRerunFailureKind = "permission-denied" | "not-rerunnable" | "error";

export interface ChecksRerunFailure {
  readonly kind: ChecksRerunFailureKind;
  readonly title: string;
  readonly description: string;
}

type ChangesTranslator = Translator<typeof pullRequestsChangesMessages.source>;

function rawMessage(error: unknown, t: ChangesTranslator): string {
  const raw = errorMessage(error, t("rerun.requestFailed"));
  // Provider errors arrive as "Source control provider github failed in rerunWorkflow: …".
  return /^Source control provider [^ ]+ failed in [^:]+:\s*(.*)$/u.exec(raw)?.[1] ?? raw;
}

export function describeChecksRerunFailure(
  error: unknown,
  t: ChangesTranslator,
): ChecksRerunFailure {
  const description = rawMessage(error, t);
  const lower = description.toLowerCase();
  if (
    lower.includes("not accessible") ||
    lower.includes("permission") ||
    lower.includes("forbidden") ||
    lower.includes("actions write") ||
    lower.includes("token")
  ) {
    return {
      kind: "permission-denied",
      title: t("rerun.permissionDenied.title"),
      description: t("rerun.permissionDenied.description"),
    };
  }
  if (
    lower.includes("cannot rerun") ||
    lower.includes("cannot re-run") ||
    lower.includes("current state") ||
    lower.includes("no failed jobs") ||
    lower.includes("unprocessable") ||
    lower.includes("422")
  ) {
    return {
      kind: "not-rerunnable",
      title: t("rerun.notRerunnable.title"),
      description: t("rerun.notRerunnable.description"),
    };
  }
  return { kind: "error", title: t("rerun.failed"), description };
}

/** "Re-running Test · web", "Re-running 3 failed jobs". */
export function checksRerunStartedTitle(
  input: {
    readonly jobName?: string | undefined;
    readonly failedJobs?: number | undefined;
  },
  t: ChangesTranslator,
): string {
  if (input.jobName) return t("rerun.startedJob", { job: input.jobName });
  return t("rerun.startedFailedJobs", { count: input.failedJobs ?? 0 });
}
