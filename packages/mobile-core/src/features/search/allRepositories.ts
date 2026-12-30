import {
  getEnvironmentServerConfigsSnapshot,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import type { CrossRepositoryReadTarget } from "@ryco/client-runtime/state/pull-request-review";

import { derived, subscribeAll } from "../../bridge/source.ts";
import { createMobileQueryReader } from "../../persistence/mobileQueryReader.ts";
import type { PhoneCore } from "../../runtime.ts";
import { workspaceSource, type Workspace } from "../chats/sources.ts";
import {
  CROSS_REPOSITORY_RETRY_AFTER_MS,
  crossRepositoryMachines,
  crossRepositorySearchNotice,
  crossRepositorySearchRead,
  indexCrossRepositorySearch,
  isUnfinishedInvolvedPage,
  planPullRequestSearch,
  searchCrossRepositoryIndex,
  type CrossRepositorySearchRead,
} from "../pullRequests/model/crossRepositorySearchModel.ts";
import { pullRequestSearchGroup } from "./model/pullRequestSearchSource.ts";
import type { SearchGroup } from "./model/searchModel.ts";
import { searchText } from "./texts.ts";

/**
 * Pull requests the person wrote or was asked to review, on every connected machine. The nodes
 * are asked from here until `close`: hold it only while the results are on screen.
 */
export function openAllRepositoriesSearch(
  core: Pick<PhoneCore, "hub" | "registry" | "settings" | "pullRequests">,
  onChange: () => void,
) {
  const { reads, supervisor } = core.pullRequests;
  const query = reads.pullRequestInvolvedQuery;
  const workspace = workspaceSource(core);

  /** One node's read. Another machine coming or going leaves it alone. */
  const openRead = (target: CrossRepositoryReadTarget) => {
    const reader = createMobileQueryReader(query, {
      supervisor,
      isFocused: () => true,
      onChange: () => {
        follow();
        onChange();
      },
    });
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** Only an unfinished answer is asked for again, a few times. */
    const follow = () => {
      const { data, error, fromCurrentSession, isFetching } = reader.read();
      const unfinished = fromCurrentSession && isUnfinishedInvolvedPage(data);
      if (!unfinished) attempt = 0;
      const delay = CROSS_REPOSITORY_RETRY_AFTER_MS[attempt];
      if (!unfinished || isFetching || error || delay === undefined) {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        return;
      }
      timer ??= setTimeout(() => {
        timer = null;
        attempt += 1;
        void reader.read().refetch();
      }, delay);
    };
    const readOf = derived(
      (input: Parameters<typeof crossRepositorySearchRead>[0] & { readonly attempt: number }) =>
        crossRepositorySearchRead(input, input.attempt),
    );
    reader.show(target, target.environmentId);
    follow();
    return {
      read: () => {
        const { data, error, fromCurrentSession, isFetching } = reader.read();
        return readOf({ data, error, fromCurrentSession, isFetching, attempt });
      },
      stop: () => {
        if (timer !== null) clearTimeout(timer);
        reader.stop();
      },
    };
  };

  const planOf = derived(
    (
      input: Pick<Workspace, "environments" | "projects"> & {
        readonly configs: ReturnType<typeof getEnvironmentServerConfigsSnapshot>;
      },
    ) => {
      const plan = planPullRequestSearch(
        input.projects,
        input.environments,
        crossRepositoryMachines(input.environments, input.configs),
      );
      return { plan, keys: plan.targets.map((target) => query.keyOf(target)!) };
    },
  );
  const planNow = () => {
    const { environments, projects } = workspace.read();
    return planOf({ environments, projects, configs: getEnvironmentServerConfigsSnapshot() });
  };
  const indexOf = derived(
    (input: {
      readonly plan: ReturnType<typeof planNow>["plan"];
      readonly reads: ReadonlyArray<CrossRepositorySearchRead | undefined>;
    }) => indexCrossRepositorySearch(input.plan, input.reads),
  );
  const answerOf = derived(
    (input: { readonly text: string; readonly index: ReturnType<typeof indexOf> }) =>
      searchCrossRepositoryIndex(input.text, input.index),
  );

  const open = new Map<string, ReturnType<typeof openRead>>();
  const stop = subscribeAll([workspace.subscribe, subscribeEnvironmentServerConfigs], onChange);

  return {
    /** Reads what the plan names now. */
    ask: (): void => {
      const { plan, keys } = planNow();
      for (const [key, read] of open) {
        if (keys.includes(key)) continue;
        open.delete(key);
        read.stop();
      }
      plan.targets.forEach((target, index) => {
        const key = keys[index]!;
        if (!open.has(key)) open.set(key, openRead(target));
      });
    },
    read: (
      text: string,
    ): {
      readonly group: SearchGroup;
      readonly notice: ReturnType<typeof crossRepositorySearchNotice>;
      readonly partial: boolean;
    } => {
      const { plan, keys } = planNow();
      const index = indexOf({ plan, reads: keys.map((key) => open.get(key)?.read()) });
      const answer = answerOf({ text, index });
      const t = searchText();
      const notice = crossRepositorySearchNotice(answer, plan.targets.length > 0);
      return {
        group: pullRequestSearchGroup(answer, t),
        notice: {
          message: [answer.unavailable ?? t("pullRequests.all"), ...answer.notices].join(" "),
          actionLabel: notice.actionLabel === null ? null : t("pullRequests.refresh"),
        },
        partial: answer.partial,
      };
    },
    refresh: (): void => {
      for (const target of planNow().plan.targets) reads.refreshInvolvedPullRequests(target);
    },
    close: (): void => {
      stop();
      for (const read of open.values()) read.stop();
      open.clear();
    },
  };
}
