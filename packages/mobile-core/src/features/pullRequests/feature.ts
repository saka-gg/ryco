import { splitFilePath } from "@ryco/client-runtime/state/pull-request-review";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { machineFactsSource, workspaceSource } from "../chats/sources.ts";
import { pullRequestsContract } from "./contract.ts";
import { createFileDocument } from "./filePresentation.ts";
import { createFileComments } from "./lineComments.ts";
import { openPullRequestDetail, type PullRequestDetailView } from "./detailView.ts";
import {
  openPullRequestList,
  pullRequestTabCommands,
  type PullRequestListView,
} from "./listView.ts";
import { pullRequestText } from "./presentation.ts";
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
  const openDetail = (viewId: string) => {
    const view = details.get(viewId);
    if (view === undefined) throw new Error("The pull request is not open.");
    return view;
  };
  /** The screen's topics share one view, whichever is subscribed first. */
  const holdDetail =
    (params: Parameters<typeof openPullRequestDetail>[2]) => (onChange: () => void) =>
      details.hold(params.viewId, () => openPullRequestDetail(core, workspace, params), onChange);
  const patchFailure = failureOf(pullRequestsContract.commands.patch);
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
        read: () => openDetail(params.viewId).read(),
        subscribe: holdDetail(params),
      }),
      file: ({ path, ...params }) => {
        const memo = { documentOf: createFileDocument(), commentsOf: createFileComments() };
        return {
          read: () => openDetail(params.viewId).readFile(path, memo),
          subscribe: holdDetail(params),
        };
      },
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
      webLink: async ({ viewId, path, line, side }) => ({
        url:
          details.get(viewId)?.webLink(
            path === null
              ? null
              : {
                  path,
                  anchor: line === null || side === null ? null : { line, side },
                },
          ) ?? null,
      }),
      setViewed: onDetail((view, { path, viewed }) => view.setViewed(path, viewed)),
      keepPatch: onDetail((view, { keep }) => view.keepPatch(keep)),
      patch: async ({ viewId, path }) => {
        const text = details.get(viewId)?.patchOf(path) ?? null;
        if (text === null) throw patchFailure("unavailable", pullRequestText()("file.failed"));
        return { fileName: `${splitFilePath(path).name}.patch`, text };
      },
      openSheet: onDetail((view, { kind, threadId }) => view.openSheet(kind, threadId)),
      commentOnLines: onDetail((view, { path, from, to }) => view.commentOnLines(path, from, to)),
      editComment: onDetail((view, { commentId }) => view.editComment(commentId)),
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
