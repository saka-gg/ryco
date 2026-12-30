import {
  GUIDE_SECTIONS,
  guideSectionOf,
  isOversizedDiffError,
} from "@ryco/client-runtime/state/pull-request-review";
import type { EnvironmentId, SourceControlChangeRequestDetail } from "@ryco/contracts";

import { derived } from "../../bridge/source.ts";
import {
  createMobileQueryReader,
  type MobileQueryReaderDeps,
} from "../../persistence/mobileQueryReader.ts";
import type { PullRequestDiffReadStatus } from "./model/pullRequestDetailModel.ts";
import { splitPullRequestPatch, type PullRequestPatchFile } from "./model/pullRequestDiffModel.ts";
import type { PullRequestDiffInput, PullRequestReads } from "./pullRequestReads.ts";

/** How far the read of a pull request's changes is; a host refuses very large ones. */
export function pullRequestDiffStatus(input: {
  readonly enabled: boolean;
  readonly hasFiles: boolean;
  readonly error: string | null;
}): PullRequestDiffReadStatus {
  if (!input.enabled) return "waiting";
  if (input.hasFiles) return "ready";
  if (input.error === null) return "loading";
  return isOversizedDiffError(input.error) ? "oversized" : "error";
}

/** The diff is read at the detail's own head and base: other ones are another diff. */
export const pullRequestDiffInput = (input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly number: number | null;
  readonly detail: SourceControlChangeRequestDetail | null;
  readonly commitSha: string | undefined;
  readonly enabled: boolean;
}): PullRequestDiffInput => ({
  environmentId: input.environmentId,
  cwd: input.cwd,
  number: input.number,
  headSha: input.detail?.headSha ?? null,
  baseRefName: input.detail?.baseRefName ?? null,
  baseSha: input.detail?.baseSha ?? null,
  commitSha: input.commitSha ?? null,
  enabled: input.enabled && input.detail !== null,
});

export interface PullRequestDiffReading {
  readonly status: PullRequestDiffReadStatus;
  /** In the order of the review guide; null until the diff is here. */
  readonly files: ReadonlyArray<PullRequestPatchFile> | null;
  readonly patch: string | null;
  readonly error: string | null;
  /** From this connection, with nothing newer on its way. */
  readonly current: boolean;
  /** Whether what is shown is still what the host has, without asking it. */
  readonly stillCurrent: () => boolean;
}

/** What needs a careful look first, as the review guide has it; the usual order within a group. */
export const inGuideOrder = (
  files: ReadonlyArray<PullRequestPatchFile>,
): ReadonlyArray<PullRequestPatchFile> =>
  GUIDE_SECTIONS.flatMap((section) => files.filter((file) => guideSectionOf(file) === section));

/**
 * One screen's changes: the whole pull request's or one commit's, split into
 * files once per patch.
 */
export function followPullRequestDiff(reads: PullRequestReads, deps: MobileQueryReaderDeps) {
  const reader = createMobileQueryReader(reads.pullRequestDiffQuery, deps);
  const split = derived(({ patch }: { readonly patch: string }) =>
    inGuideOrder(splitPullRequestPatch(patch)),
  );
  let shown: {
    readonly input: PullRequestDiffInput;
    readonly detail: SourceControlChangeRequestDetail | null;
  } | null = null;
  return {
    show: (input: Parameters<typeof pullRequestDiffInput>[0]) => {
      shown = { input: pullRequestDiffInput(input), detail: input.detail };
      reader.show(shown.input, input.environmentId);
    },
    read: (): PullRequestDiffReading => {
      const { data: patch, error, isCurrent: current, liveSession } = reader.read();
      const files = patch === null ? null : split({ patch });
      const message = error?.message ?? null;
      return {
        status: pullRequestDiffStatus({
          enabled: shown?.input.enabled === true,
          hasFiles: files !== null,
          error: message,
        }),
        files,
        patch,
        error: message,
        current,
        stillCurrent: () =>
          current &&
          patch !== null &&
          shown !== null &&
          shown.detail !== null &&
          reads.pullRequestPatchStillCurrent(shown.input, {
            detail: shown.detail,
            patch,
            session: liveSession ?? null,
          }),
      };
    },
    refetch: () => reader.read().refetch(),
    onFocus: reader.onFocus,
    stop: reader.stop,
  };
}
