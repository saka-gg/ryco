import { EnvironmentId } from "@ryco/contracts/base-schemas";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import type { chatsContract } from "./contract.ts";
import {
  archivedEmptyCopy,
  archivedEnvironmentsOf,
  archivedRowText,
  type ArchivedThreadRow,
  buildArchivedThreadSections,
  flattenArchivedSections,
} from "./model/archivedThreadsModel.ts";
import type { ChatsSession } from "./session.ts";
import {
  machineFactsSource,
  workspaceSource,
  type MachineFactsOf,
  type Workspace,
} from "./sources.ts";

type ArchivedTopic = (typeof chatsContract)["topics"]["archived"];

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
        }): TopicValue<ArchivedTopic> => {
          const { environments } = input.workspace;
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
                  : archivedEmptyCopy(params.query.trim().length > 0 || params.machineId !== null),
            },
            lists: {
              rows: items.map((item) =>
                item.kind === "section"
                  ? {
                      id: item.key,
                      content: { kind: "section", title: item.title, detail: item.detail },
                    }
                  : {
                      id: item.key,
                      content: {
                        kind: "chat",
                        environmentId: item.row.environmentId,
                        threadId: item.row.threadId,
                        title: item.row.title,
                        canRestore: item.row.canRestore,
                        ...archivedRowText(item.row),
                      },
                    },
              ),
            },
          };
        },
      );
      return {
        read: () => build({ workspace: workspace.read(), factsOf: facts.read() }),
        subscribe: (onChange) => subscribeAll([workspace.subscribe, facts.subscribe], onChange),
      };
    },
    row: (id: string): ArchivedThreadRow | undefined =>
      sectionsOf(workspace.read(), { query: "", machineId: null })
        .flatMap((section) => section.rows)
        .find((row) => row.key === id),
  };
}
