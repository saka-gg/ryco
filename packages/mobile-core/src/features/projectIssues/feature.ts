import type { SourceControlIssueDetail } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";

import { CommandFailure, implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { explorerText } from "../projectExplorer/model.ts";
import { explorerResource } from "../projectExplorer/resource.ts";
import { addIssueTask, issueTaskLabel } from "../projectExplorer/task.ts";
import { parsePullRequestNumberParam } from "../pullRequests/model/pullRequestDetailModel.ts";
import { projectIssuesContract } from "./contract.ts";
import {
  applyPolishedIssueContent,
  buildCreateIssueInput,
  buildPolishIssueInput,
  commentBodyToSend,
  issueStateOptions,
  issueText,
} from "./model.ts";
import { detailView, issueChoices, listView, loadList } from "./view.ts";

type Topics = typeof projectIssuesContract.topics;
type Detail = Topics["detail"]["params"]["Type"];
type Form = Topics["newIssue"]["params"]["Type"];
type Choices = Awaited<ReturnType<typeof issueChoices>>;

function checkedNumber(number: string, params: Detail, issue: SourceControlIssueDetail) {
  const requested = parsePullRequestNumberParam(params.number);
  if (requested === null || requested !== issue.number || number !== String(requested))
    throw new CommandFailure("failed", issueText()("missingIssue"));
  return number;
}

export function projectIssuesFeature(core: PhoneCore): Feature {
  const resource = explorerResource(core, "issues");
  return implementFeature(projectIssuesContract, {
    topics: {
      list: (params) => {
        const reader = resource.open(params, {
          kind: "list",
          methods: [WS_METHODS.sourceControlListIssues],
          delayMs: params.query.trim() && !params.searchAll ? 250 : 0,
          load: (target, isCurrent) => loadList(target, params, isCurrent),
        });
        return {
          subscribe: reader.subscribe,
          read: () => {
            const { value, loading, problem, can } = reader.read();
            const t = issueText();
            const { rows, searchAll, notice, empty } = listView(value, params);
            return {
              state: {
                title: t("issues"),
                loading: loading ? t("loading") : null,
                problem,
                retry: problem ? explorerText()("retry") : null,
                search: t("search"),
                searchAll,
                notice,
                empty: loading || problem ? null : empty,
                filters: issueStateOptions(t).map(({ value, label }) => ({
                  id: value,
                  label,
                  selected: value === params.state,
                })),
                newIssue: can(WS_METHODS.sourceControlCreateIssue) ? t("newIssue") : null,
              },
              lists: { rows },
            };
          },
        };
      },
      detail: (params) => {
        const number = parsePullRequestNumberParam(params.number);
        const reader = resource.open(params, {
          kind: "detail",
          methods: [WS_METHODS.sourceControlGetIssue],
          load: async ({ client, cwd }) => {
            if (!number) throw new Error(issueText()("missingIssue"));
            const detail = await client.sourceControl.getIssue({
              cwd,
              reference: String(number),
              fullContent: true,
            });
            checkedNumber(String(number), params, detail);
            return detail;
          },
        });
        return {
          subscribe: reader.subscribe,
          read: () => {
            const { value, revision, loading, problem, busy, can } = reader.read();
            const t = issueText();
            const { header, rows } = detailView(value);
            return {
              state: {
                title: number ? `#${number}` : t("issue"),
                header,
                revision,
                loading: number && loading ? t("loadingDetail") : null,
                problem: number ? problem : t("missingIssue"),
                retry: number && problem ? explorerText()("retry") : null,
                busy: busy ? t("busy") : null,
                task: can(WS_METHODS.serverCreateLocalTask) ? issueTaskLabel(params, value) : null,
                comment: can(WS_METHODS.sourceControlAddIssueComment) ? t("comment") : null,
                draft: t("draft"),
                send: t("send"),
                cancel: t("cancel"),
              },
              lists: { rows },
            };
          },
        };
      },
      newIssue: (params) => {
        const reader = resource.open(params, {
          kind: "newIssue",
          methods: [WS_METHODS.sourceControlCreateIssue],
          load: issueChoices,
        });
        return {
          subscribe: reader.subscribe,
          read: () => {
            const { value, revision, loading, problem, busy, can } = reader.read();
            const t = issueText();
            const create = can(WS_METHODS.sourceControlCreateIssue);
            return {
              state: {
                title: t("newIssue"),
                revision,
                busy: busy ? t("busy") : null,
                loading: loading ? t("loadingMeta") : null,
                retry: problem || value?.partial ? explorerText()("retry") : null,
                problem: problem ?? (!loading && !busy && !create ? t("blocked") : null),
                notice: value?.partial ? t("metaFailed") : null,
                subject: t("title"),
                titleHint: t("titleHint"),
                body: t("body"),
                bodyHint: t("bodyHint"),
                labels: t("labels"),
                assignees: t("assignees"),
                cancel: t("cancel"),
                create: create ? t("create") : null,
                polish:
                  create && can(WS_METHODS.textGenerationGenerateIssueContent) ? t("polish") : null,
              },
              lists: { labels: value?.labels ?? [], assignees: value?.assignees ?? [] },
            };
          },
        };
      },
    },
    commands: {
      comment: (edit) =>
        resource.write<Detail, {}, SourceControlIssueDetail>(
          edit,
          WS_METHODS.sourceControlAddIssueComment,
          async ({ client, cwd }, params, detail) => {
            const reference = checkedNumber(edit.number, params, detail);
            const body = commentBodyToSend(edit.body);
            if (body === null) throw new CommandFailure("failed", issueText()("commentEmpty"));
            await client.sourceControl.addIssueComment({ cwd, reference, body });
            return {};
          },
          issueText()("commentFailed"),
          "detail",
        ),
      addTask: (edit) =>
        resource.write<Detail, { taskId: string | null }, SourceControlIssueDetail>(
          edit,
          WS_METHODS.serverCreateLocalTask,
          async (target, params, detail) => {
            checkedNumber(edit.number, params, detail);
            return addIssueTask(core, target, detail);
          },
          issueText()("taskFailed"),
          "detail",
        ),
      create: (edit) =>
        resource.write<Form, { number: string }, Choices>(
          edit,
          WS_METHODS.sourceControlCreateIssue,
          async ({ client, cwd }, _params, choices) => {
            const t = issueText();
            const built = buildCreateIssueInput(cwd, edit.draft, t);
            if (!built.ok) throw new CommandFailure("failed", built.message);
            if (
              built.input.labels?.some(
                (name) => !choices.labels.some((option) => option.id === name),
              ) ||
              built.input.assignees?.some(
                (login) => !choices.assignees.some((option) => option.id === login),
              )
            )
              throw new CommandFailure("failed", t("staleMeta"));
            const result = await client.sourceControl.createIssue(built.input);
            return { number: String(result.issue.number) };
          },
          issueText()("createFailed"),
          "newIssue",
        ),
      polish: (edit) =>
        resource.write(
          edit,
          WS_METHODS.textGenerationGenerateIssueContent,
          async ({ client, cwd }) => {
            const input = buildPolishIssueInput(cwd, edit.draft);
            if (!input) throw new CommandFailure("failed", issueText()("enterBody"));
            const polished = await client.textGeneration.generateIssueContent(input);
            return { draft: applyPolishedIssueContent(edit.draft, polished) };
          },
          issueText()("polishFailed"),
          "newIssue",
        ),
    },
  });
}
