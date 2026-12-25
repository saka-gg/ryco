import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { machineFactsSource, workspaceSource } from "../chats/sources.ts";
import { pullRequestsContract } from "./contract.ts";
import { openPullRequestDetail, type PullRequestDetailView } from "./detailView.ts";
import {
  openPullRequestList,
  pullRequestTabCommands,
  type PullRequestListView,
} from "./listView.ts";
import { createScreenViews } from "./view.ts";

const EMPTY = {};

/** The Pull requests tab, a project's own list, and one pull request. */
export function pullRequestsFeature(core: PhoneCore): Feature {
  const workspace = workspaceSource(core);
  const facts = machineFactsSource(core);
  const lists = createScreenViews<PullRequestListView>();
  const details = createScreenViews<PullRequestDetailView>();
  const tab = pullRequestTabCommands(core.pullRequests.tabState);

  const viewOf = (viewId: string) => lists.get(viewId) ?? details.get(viewId);
  /** A command of a screen that has gone does nothing. */
  const onDetail =
    <Payload extends { readonly viewId: string }>(
      act: (view: PullRequestDetailView, payload: Payload) => void | Promise<void>,
    ) =>
    async (payload: Payload) => {
      const view = details.get(payload.viewId);
      if (view !== undefined) await act(view, payload);
      return EMPTY;
    };
  const onTab =
    <Payload>(act: (payload: Payload) => void) =>
    async (payload: Payload) => {
      act(payload);
      return EMPTY;
    };

  return implementFeature(pullRequestsContract, {
    topics: {
      list: ({ viewId, environmentId, projectId }) => {
        const fixed =
          environmentId === null || projectId === null ? null : { environmentId, projectId };
        return {
          read: () => {
            const view = lists.get(viewId);
            if (view === undefined) throw new Error("The pull request list is not open.");
            return view.read();
          },
          subscribe: (onChange) =>
            lists.hold(
              viewId,
              () => openPullRequestList(core, { workspace, facts }, fixed),
              onChange,
            ),
        };
      },
      detail: (params) => ({
        read: () => {
          const view = details.get(params.viewId);
          if (view === undefined) throw new Error("The pull request is not open.");
          return view.read();
        },
        subscribe: (onChange) =>
          details.hold(
            params.viewId,
            () => openPullRequestDetail(core, workspace, params),
            onChange,
          ),
      }),
      file: ({ number, path }) => ({
        read: () => ({
          state: {
            title: `#${number}`,
            heading: "Changes are not in this app yet",
            detail: `${path} can be read on the host, or in Ryco on the web. The conversation, checks and actions of the pull request are here.`,
            openLabel: "Open pull request",
          },
          lists: {},
        }),
        subscribe: () => () => undefined,
      }),
    },
    commands: {
      setOnScreen: async ({ viewId, onScreen }) => {
        viewOf(viewId)?.setOnScreen(onScreen);
        return EMPTY;
      },
      refresh: async ({ viewId }) => {
        await viewOf(viewId)?.refresh();
        return EMPTY;
      },
      selectMachine: onTab(({ environmentId }) => tab.selectMachine(environmentId)),
      selectRepository: onTab(({ repositoryId }) => tab.selectRepository(repositoryId)),
      selectSegment: onTab(({ segment }) => tab.selectSegment(segment)),
      changeFilter: onTab(({ change }) => tab.changeFilter(change)),
      search: async ({ viewId, query }) => {
        lists.get(viewId)?.search(query);
        return EMPTY;
      },
      selectTab: onDetail((view, { tab: next }) => view.selectTab(next)),
      answerNotice: async ({ viewId }) => {
        // The list's notice only offers another try.
        await (details.get(viewId)?.answerNotice() ?? lists.get(viewId)?.refresh());
        return EMPTY;
      },
      openCurrent: onDetail((view) => view.openCurrent()),
      webLink: async ({ viewId }) => ({ url: details.get(viewId)?.webLink() ?? null }),
      openSheet: onDetail((view, { kind, threadId }) => view.openSheet(kind, threadId)),
      closeSheet: onDetail((view) => view.closeSheet()),
      editSheet: onDetail((view, { title, body }) => view.editSheet(title, body)),
      selectSheetOption: onDetail((view, { id }) => view.selectSheetOption(id)),
      setDeleteBranch: onDetail((view, { on }) => view.setDeleteBranch(on)),
      searchPicker: onDetail((view, { query }) => view.searchPicker(query)),
      togglePicked: onDetail((view, { id }) => view.togglePicked(id)),
      adoptDraft: onDetail((view) => view.adoptDraft()),
      submitSheet: onDetail((view, { title, body }) => view.submitSheet(title, body)),
      ask: onDetail((view, { about }) => view.ask(about)),
      confirm: onDetail((view, { id }) => view.confirm(id)),
      cancelQuestion: onDetail((view) => view.cancelQuestion()),
      selectMergeOption: onDetail((view, { id }) => view.selectMergeOption(id)),
      resolveThread: onDetail((view, { threadId, resolved }) =>
        view.resolveThread(threadId, resolved),
      ),
      rerunFailedChecks: onDetail((view) => view.rerunFailedChecks()),
      complete: async ({ viewId, text, cursor }) => ({
        suggestions: (await details.get(viewId)?.complete(text, cursor)) ?? [],
      }),
    },
  });
}
