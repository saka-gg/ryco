import { CHAT_PROJECT_LABEL } from "@ryco/client-runtime/state/composer";
import { EnvironmentId } from "@ryco/contracts/base-schemas";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import type { chatsContract } from "./contract.ts";
import {
  archivedEnvironmentsOf,
  type ArchivedThreadRow,
  buildArchivedThreadSections,
  flattenArchivedSections,
} from "./model/archivedThreadsModel.ts";
import { agoLabel, epochOf, type HomeTexts } from "./model/homeWords.ts";
import type { ChatsSession } from "./session.ts";
import {
  machineFactsSource,
  workspaceSource,
  type MachineFactsOf,
  type Workspace,
} from "./sources.ts";
import { homeTexts } from "./texts.ts";

type ArchivedTopic = (typeof chatsContract)["topics"]["archived"];

/** What an archived row says beyond its title. */
function rowText(row: ArchivedThreadRow, nowMs: number, t: HomeTexts) {
  const time = agoLabel(epochOf(row.archivedAt) ?? nowMs, nowMs, t, true);
  return {
    archived: t("archive.at", { time }),
    accessibilityLabel: t("archive.label", { title: row.title, time, machine: row.nodeLabel }),
    accessibilityHint: row.canRestore ? t("archive.hint") : null,
    restoreLabel: t("archive.restoreLabel", { title: row.title }),
  };
}

const wordsOf = (t: HomeTexts): TopicValue<ArchivedTopic>["state"]["words"] => ({
  title: t("archive.title"),
  search: t("archive.search"),
  clearSearch: t("words.clearSearch"),
  allMachines: t("machine.all"),
  restore: t("archive.restore"),
  copyId: t("action.copyId"),
});

/** Archived chats, and the rows `restore` names by id. */
export function createArchive(session: ChatsSession) {
  const workspace = workspaceSource(session.core);
  const facts = machineFactsSource(session.core);
  const sectionsOf = (
    { environments, projects, threads }: Workspace,
    params: ArchivedTopic["params"]["Type"],
  ) =>
    buildArchivedThreadSections({
      projects,
      threads,
      environments: archivedEnvironmentsOf(environments),
      environmentId: params.machineId === null ? null : EnvironmentId.make(params.machineId),
      query: params.query,
    });

  return {
    source: (params: ArchivedTopic["params"]["Type"]): TopicSource<ArchivedTopic> => {
      const build = derived(
        (input: {
          readonly workspace: Workspace;
          readonly factsOf: MachineFactsOf;
          readonly t: HomeTexts;
        }): TopicValue<ArchivedTopic> => {
          const { environments } = input.workspace;
          const { t } = input;
          const nowMs = Date.now();
          const filtered = params.query.trim().length > 0 || params.machineId !== null;
          const several = environments.length > 1;
          const items = flattenArchivedSections(sectionsOf(input.workspace, params), several);
          return {
            state: {
              machines: several
                ? environments.map(({ environmentId, label }) => ({
                    id: environmentId,
                    label,
                    kind: input.factsOf(environmentId, label).kind,
                  }))
                : [],
              emptyState:
                items.length > 0
                  ? null
                  : filtered
                    ? { title: t("archive.noMatch.title"), detail: t("archive.noMatch.detail") }
                    : { title: t("archive.empty.title"), detail: t("archive.empty.detail") },
              words: wordsOf(t),
            },
            lists: {
              rows: items.map((item) =>
                item.kind === "section"
                  ? {
                      id: item.key,
                      content: {
                        kind: "section",
                        title: item.title === CHAT_PROJECT_LABEL ? t("project.none") : item.title,
                        detail: item.detail,
                      },
                    }
                  : {
                      id: item.key,
                      content: {
                        kind: "chat",
                        environmentId: item.row.environmentId,
                        threadId: item.row.threadId,
                        title: item.row.title,
                        canRestore: item.row.canRestore,
                        ...rowText(item.row, nowMs, t),
                      },
                    },
              ),
            },
          };
        },
      );
      return {
        read: () =>
          build({ workspace: workspace.read(), factsOf: facts.read(), t: homeTexts.read() }),
        subscribe: (onChange) =>
          subscribeAll([workspace.subscribe, facts.subscribe, homeTexts.subscribe], onChange),
      };
    },
    row: (id: string): ArchivedThreadRow | undefined =>
      sectionsOf(workspace.read(), { query: "", machineId: null })
        .flatMap((section) => section.rows)
        .find((row) => row.key === id),
  };
}
