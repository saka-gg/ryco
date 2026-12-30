import { derived, subscribeAll } from "../../bridge/source.ts";
import { createMobileQueryReader } from "../../persistence/mobileQueryReader.ts";
import type { PhoneCore } from "../../runtime.ts";
import { workspaceSource, type Workspace } from "../chats/sources.ts";
import {
  derivePullRequestListScreen,
  pullRequestListReadInputs,
  pullRequestTabListFilters,
} from "../pullRequests/model/pullRequestListModel.ts";
import {
  actingPullRequestMachine,
  derivePullRequestRepositoryChoices,
  pullRequestMachineIds,
  readablePullRequestConnection,
  resolvePullRequestRepositoryChoice,
} from "../pullRequests/model/pullRequestRepositoriesModel.ts";
import { pullRequestSearchOf } from "../pullRequests/model/pullRequestSearchModel.ts";
import { pullRequestListFreshness } from "../pullRequests/pullRequestAnswers.ts";
import { followSourceControlProvider } from "../pullRequests/sourceControlProvider.ts";
import { pullRequestSearchGroup } from "./model/pullRequestSearchSource.ts";
import type { SearchSource } from "./source.ts";
import { searchText } from "./texts.ts";

type Read = Parameters<typeof derivePullRequestListScreen>[0]["reads"]["state"];

/**
 * Pull requests of the repository the PRs tab shows, in any state, ranked by the list's own
 * rules. The host is asked only once there is something to search.
 */
export function openPullRequestSearch(
  core: Pick<PhoneCore, "hub" | "registry" | "settings" | "pullRequests">,
  isFocused: () => boolean,
  onChange: () => void,
): SearchSource & { readonly onFocus: () => void } {
  const { apis, reads, sourceControl, supervisor, tabState } = core.pullRequests;
  const workspace = workspaceSource(core);
  const deps = { supervisor, isFocused, onChange };
  const provider = followSourceControlProvider({
    ...deps,
    apis,
    mirror: sourceControl.sourceControlProviderMirror,
  });
  const readers = {
    state: createMobileQueryReader(reads.pullRequestListQuery, deps),
    authored: createMobileQueryReader(reads.pullRequestListQuery, deps),
    reviewRequested: createMobileQueryReader(reads.pullRequestListQuery, deps),
  };

  const choiceOf = derived(
    (input: {
      readonly environments: Workspace["environments"];
      readonly projects: Workspace["projects"];
      readonly place: ReturnType<typeof tabState.read>;
    }) => {
      const { environments, projects, place } = input;
      const machine = [...pullRequestMachineIds(projects)].find((id) => id === place.environmentId);
      const ids = (wanted: (entry: (typeof environments)[number]) => boolean) =>
        new Set(environments.filter(wanted).map((entry) => entry.environmentId));
      const choices = derivePullRequestRepositoryChoices({
        projects:
          machine === undefined
            ? projects
            : projects.filter((project) => project.environmentId === machine),
        connected: ids((entry) => readablePullRequestConnection(entry.connectionState)),
        acting: ids(actingPullRequestMachine),
        environmentLabels: new Map(environments.map((entry) => [entry.environmentId, entry.label])),
      });
      return resolvePullRequestRepositoryChoice(choices, place.repositoryKey);
    },
  );
  /** The repository the PRs tab shows; null until its saved place is read. */
  const choice = () => {
    const { environments, projects } = workspace.read();
    return tabState.isLoaded()
      ? choiceOf({ environments, projects, place: tabState.read() })
      : null;
  };

  /** Null while the scope is not searched; empty while nothing is typed. */
  let query: string | null = null;
  const inputs = () => {
    const chosen = query === null || query === "" ? null : choice();
    const target = { environmentId: chosen?.environmentId ?? null, cwd: chosen?.cwd ?? null };
    const wanted = pullRequestListReadInputs({
      checkoutKnown: chosen !== null && chosen.cwd !== null,
      provider: provider.read(),
      filters: pullRequestTabListFilters({ segment: "all", state: "all", q: query ?? "" }),
    });
    return {
      state: { ...target, ...wanted.state },
      authored: { ...target, ...wanted.authored },
      reviewRequested: { ...target, ...wanted.reviewRequested },
    };
  };
  const readOf = () => derived((input: Pick<Read, "data" | "error" | "isLoading">) => input);
  const parts = { state: readOf(), authored: readOf(), reviewRequested: readOf() };
  const answerOf = derived(
    (input: {
      readonly state: Read;
      readonly authored: Read;
      readonly reviewRequested: Read;
      readonly provider: ReturnType<typeof provider.read>;
      readonly query: string;
    }) =>
      derivePullRequestListScreen({
        reads: input,
        provider: input.provider,
        filters: pullRequestTabListFilters({ segment: "all", state: "all", q: input.query }),
        narrow: { failingOnly: false, hideDrafts: false },
      }),
  );
  const refresh = () => {
    const now = inputs();
    for (const input of [now.state, now.authored, now.reviewRequested]) {
      if (input.enabled !== false) reads.requestFreshPullRequestList(input);
    }
  };

  const stop = subscribeAll([workspace.subscribe, tabState.subscribe], onChange);

  return {
    ask: (request) => {
      query = request.scopes.has("pullRequests") ? (request.query ?? "") : null;
      const chosen = query === null || query === "" ? null : choice();
      provider.show(chosen?.environmentId ?? null, chosen?.cwd ?? null);
      const now = inputs();
      readers.state.show(now.state, now.state.environmentId);
      readers.authored.show(now.authored, now.authored.environmentId);
      readers.reviewRequested.show(now.reviewRequested, now.reviewRequested.environmentId);
    },
    read: () => {
      if (query === null) return [];
      const answers = [
        readers.state.read(),
        readers.authored.read(),
        readers.reviewRequested.read(),
      ] as const;
      const part = ({ data, error, isLoading }: (typeof answers)[number]) => ({
        data,
        error,
        isLoading,
      });
      const screen = answerOf({
        state: parts.state(part(answers[0])),
        authored: parts.authored(part(answers[1])),
        reviewRequested: parts.reviewRequested(part(answers[2])),
        provider: provider.read(),
        query,
      });
      const chosen = choice();
      const t = searchText();
      const answer = pullRequestSearchOf({
        query,
        choice: chosen,
        list: { screen, ...pullRequestListFreshness(answers, screen.error), refresh },
      });
      const unavailable = !chosen
        ? t("pullRequests.noRepository")
        : chosen.connected || !query
          ? answer.unavailable
          : t("pullRequests.offline", {
              machine: chosen.environmentLabel ?? t("pullRequests.machine"),
            });
      return [pullRequestSearchGroup({ ...answer, unavailable }, t)];
    },
    onFocus: () => {
      for (const reader of [provider, ...Object.values(readers)]) reader.onFocus();
    },
    close: () => {
      stop();
      for (const reader of [provider, ...Object.values(readers)]) reader.stop();
    },
  };
}
