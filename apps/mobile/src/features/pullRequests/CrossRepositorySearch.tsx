import type { CrossRepositoryReadTarget } from "@ryco/client-runtime/state/pull-request-review";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";

import { useOnScreen } from "../../platform/useAppActive";
import { pullRequestInvolvedQuery, refreshInvolvedPullRequests } from "../../rpc/pullRequestAtoms";
import { useMobileQuery } from "../../rpc/useMobileQuery";
import { useEnvironmentServerConfigs } from "../../state/environmentServerConfigs";
import { selectProjectsAcrossEnvironments, useStore } from "../../state/threadsRuntime";
import { useHomeEnvironments } from "../home/useHomeEnvironments";
import { PullRequestFreshnessNotice } from "./PullRequestFreshnessNotice";
import {
  CROSS_REPOSITORY_RETRY_AFTER_MS,
  crossRepositoryMachines,
  crossRepositorySearchNotice,
  crossRepositorySearchRead,
  indexCrossRepositorySearch,
  isUnfinishedInvolvedPage,
  searchCrossRepositoryIndex,
  planPullRequestSearch,
  type CrossRepositorySearchRead,
  type CrossRepositorySearch as Answer,
} from "@ryco/mobile-core/features/pullRequests/model/crossRepositorySearchModel";

type Report = (key: string, read: CrossRepositorySearchRead | null) => void;

/** One component per live machine/source pair. Mounting or losing another target
 * never tears down this read. Only an unfinished server read polls in the foreground. */
function ReadTarget({
  target,
  cacheKey,
  report,
}: {
  readonly target: CrossRepositoryReadTarget;
  readonly cacheKey: string;
  readonly report: Report;
}) {
  const { data, fromCurrentSession, isFetching, error, refetch } = useMobileQuery(
    pullRequestInvolvedQuery,
    target,
    target.environmentId,
  );
  const unfinished = fromCurrentSession && isUnfinishedInvolvedPage(data);
  const [attempt, setAttempt] = useState(0);
  if (!unfinished && attempt !== 0) setAttempt(0);
  const delay = CROSS_REPOSITORY_RETRY_AFTER_MS[attempt];
  useEffect(() => {
    if (!unfinished || isFetching || error || delay === undefined) return;
    const timer = setTimeout(() => {
      setAttempt((count) => count + 1);
      void refetch();
    }, delay);
    return () => clearTimeout(timer);
  }, [unfinished, isFetching, error, delay, refetch]);

  useEffect(() => {
    report(
      cacheKey,
      crossRepositorySearchRead({ data, fromCurrentSession, isFetching, error }, attempt),
    );
  }, [report, cacheKey, data, fromCurrentSession, isFetching, error, attempt]);
  useEffect(() => () => report(cacheKey, null), [cacheKey, report]);
  return null;
}

export function CrossRepositorySearch(props: {
  readonly query: string;
  readonly children: (answer: Answer) => ReactNode;
}) {
  const onScreen = useOnScreen();
  return onScreen ? <VisibleSearch {...props} /> : null;
}

function VisibleSearch({
  query,
  children,
}: {
  readonly query: string;
  readonly children: (answer: Answer) => ReactNode;
}) {
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const environments = useHomeEnvironments();
  const configs = useEnvironmentServerConfigs();
  const plan = useMemo(() => {
    return planPullRequestSearch(
      projects,
      environments,
      crossRepositoryMachines(environments, configs),
    );
  }, [projects, environments, configs]);
  const [reads, setReads] = useState<ReadonlyMap<string, CrossRepositorySearchRead>>(new Map());
  const report = useCallback<Report>((key, read) => {
    setReads((previous) => {
      const next = new Map(previous);
      if (read) next.set(key, read);
      else next.delete(key);
      return next;
    });
  }, []);
  const targets = useMemo(
    () => plan.targets.map((target) => ({ target, key: pullRequestInvolvedQuery.keyOf(target)! })),
    [plan],
  );
  const index = useMemo(
    () =>
      indexCrossRepositorySearch(
        plan,
        targets.map(({ key }) => reads.get(key)),
      ),
    [plan, targets, reads],
  );
  const answer = useMemo(() => searchCrossRepositoryIndex(query, index), [query, index]);
  const notice = crossRepositorySearchNotice(answer, targets.length > 0);
  const refresh = () => {
    for (const { target } of targets) refreshInvolvedPullRequests(target);
  };
  return (
    <>
      {targets.map(({ key, target }) => (
        <ReadTarget key={key} cacheKey={key} report={report} target={target} />
      ))}
      <PullRequestFreshnessNotice
        savedAt={null}
        message={notice.message}
        action={notice.actionLabel ? { label: notice.actionLabel, run: refresh } : undefined}
      />
      {children(answer)}
    </>
  );
}
