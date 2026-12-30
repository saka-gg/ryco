import { i18n } from "@ryco/client-runtime/i18n";
import { settingsDataMessages } from "@ryco/client-runtime/i18n/messages/settingsData";
import {
  buildConversationImportView,
  createConversationImportController,
  SESSION_IMPORT_SOURCES,
  type ConversationImportItemView,
} from "@ryco/client-runtime/state/sessionImport";
import { selectProjectsAcrossEnvironments, useStore } from "@ryco/client-runtime/state/threads";

import { derived, subscribeAll } from "../../../bridge/source.ts";
import { machinePageValue, machineSettings, machineText } from "../machineSettings.ts";
import {
  createMachineImportClient,
  machineImportCanRun,
  machineImportProjects,
  machineImportStatus,
} from "../model/machineImportModel.ts";
import {
  buttonRow,
  choiceRow,
  menuRow,
  noteRow,
  switchRow,
  textRow,
  type PageReference,
  type PageRow,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";

const LONGEST_SEARCH = 200;

/**
 * Brings a machine's Codex, Claude Code or Pi conversations into Ryco, by the flow and rules the
 * web shares: choose the source and its store, search, select, choose the project and who
 * continues, then import one conversation at a time. For its owner, while connected.
 */
export function machineImportPage(core: SettingsCore, reference: PageReference): SettingsPage {
  const machine = machineSettings(core, reference);
  const { environmentId } = machine;
  const controller = createConversationImportController();
  const client = createMachineImportClient(() => core.settings.clientOf(environmentId));
  const projectsOf = derived(
    ({ all }: { readonly all: ReturnType<typeof selectProjectsAcrossEnvironments> }) =>
      machineImportProjects(all, environmentId),
  );
  const readInput = () => {
    const { editable, config } = machine.read();
    return {
      allowed: editable,
      projects: projectsOf({ all: selectProjectsAcrossEnvironments(useStore.getState()) }),
      providerOptions: config?.providers ?? [],
    };
  };
  const follow = () => controller.setInput({ ...readInput(), client });

  /** One found conversation, and for one whose import ended uncertain what the web offers. */
  const conversationRows = (row: ConversationImportItemView, isLocked: boolean) => {
    const t = i18n.translator(i18n.getSnapshot(), settingsDataMessages);
    const { item, recovery } = row;
    const id = `conversation.${item.key}`;
    const button = (name: string, label: string, act: () => Promise<void>) =>
      buttonRow({ id: `${id}.${name}`, label, isEnabled: !isLocked, act });
    const rows: Array<PageRow> = [
      choiceRow({
        id,
        label: item.title,
        detail: [
          [
            item.cwd || t("import.folderUnknown"),
            t("import.messages", { count: item.messageCount }),
            ...(item.archived ? [t("import.archived")] : []),
          ].join(" · "),
          ...(row.status === null ? [] : [machineImportStatus(row.status, machineText())]),
        ].join("\n"),
        isSelected: row.selected,
        isEnabled: !isLocked && row.selectable,
        act: () => controller.setSelected(item.key, !row.selected),
      }),
    ];
    if (!item.quarantined) return rows;
    if (recovery !== null) {
      rows.push(
        noteRow(
          `${id}.copies`,
          [
            recovery.notice,
            ...recovery.candidates.map((copy) =>
              t("import.copy", { id: copy.id, count: copy.messageCount }),
            ),
          ].join("\n"),
        ),
      );
    }
    rows.push(button("inspect", t("import.inspect"), () => controller.inspect(item.key)));
    if (row.canInspectNextPage) {
      rows.push(
        button("inspect-next", t("import.inspectNext"), () => controller.inspectNextPage(item.key)),
      );
    }
    if (row.canAdopt) {
      rows.push(button("adopt", t("import.adopt"), () => controller.adopt(item.key)));
    }
    return rows;
  };

  return {
    read: () => {
      const t = machineText();
      const words = i18n.translator(i18n.getSnapshot(), settingsDataMessages);
      const now = machine.read();
      const input = readInput();
      const state = controller.getSnapshot();
      const view = buildConversationImportView(state, input);
      const isLocked = view.busy || !view.allowed;
      const pick = (option: {
        readonly id: string;
        readonly label: string;
        readonly placeholder: string;
        readonly chosen: string;
        readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>;
        readonly choose: (id: string) => void;
      }) =>
        menuRow({
          id: option.id,
          label: option.label,
          value: option.options.find(({ id }) => id === option.chosen)?.label ?? option.placeholder,
          isEnabled: !isLocked && option.options.length > 0,
          choices: option.options.map(({ id, label }) => ({
            id,
            label,
            isSelected: id === option.chosen,
          })),
          choose: option.choose,
        });
      const page = machinePageValue(words("import.title"), now, () => [
        {
          id: "source",
          footer: words("import.sourceDescription"),
          rows: [
            pick({
              id: "source",
              label: words("import.source"),
              placeholder: t("import.sourcePlaceholder"),
              chosen: state.source,
              options: SESSION_IMPORT_SOURCES.map(({ value, label }) => ({ id: value, label })),
              choose: (id) => {
                const source = SESSION_IMPORT_SOURCES.find(({ value }) => value === id);
                if (source !== undefined) controller.setSource(source.value);
              },
            }),
            pick({
              id: "store",
              label: t("import.store"),
              placeholder: words("import.storePlaceholder"),
              chosen: view.activeStore?.key ?? "",
              options: state.stores.map(({ key, label, instanceIds }) => ({
                id: key,
                label:
                  instanceIds.length > 0 ? label : `${label} (${t("import.storeUnavailable")})`,
              })),
              choose: controller.setStore,
            }),
          ],
        },
        {
          id: "search",
          title: t("import.search"),
          footer: state.notices.map((notice) => machineImportStatus(notice, t)).join("\n") || null,
          rows: [
            textRow({
              id: "search",
              label: "",
              text: state.search,
              placeholder: t("import.searchPlaceholder"),
              accessibilityLabel: words("import.searchLabel"),
              isEnabled: !isLocked,
              isLive: true,
              submit: (text) => controller.setSearch(text.slice(0, LONGEST_SEARCH)),
            }),
            switchRow({
              id: "archived",
              label: words("import.includeArchived"),
              isOn: state.includeArchived,
              isEnabled: !isLocked,
              set: controller.setIncludeArchived,
            }),
            buttonRow({
              id: "find",
              symbol: "magnifyingglass",
              label: words("import.find"),
              isEnabled: view.canFind,
              act: controller.find,
            }),
          ],
        },
        // Before the conversations, which may be many: what is imported needs both.
        {
          id: "project",
          title: words("import.project"),
          footer:
            input.projects.length > 0 ? words("import.projectDescription") : t("import.noProjects"),
          rows: [
            pick({
              id: "project",
              label: t("import.projectLabel"),
              placeholder: words("import.projectPlaceholder"),
              chosen: view.projectId,
              options: input.projects.map(({ id, name }) => ({ id, label: name })),
              choose: controller.setProject,
            }),
          ],
        },
        {
          id: "continue",
          title: words("import.continue"),
          footer:
            view.continuationStatus === null || view.activeStore === undefined
              ? words("import.continueDescription")
              : machineImportStatus(view.continuationStatus, t),
          rows: [
            pick({
              id: "agent",
              label: t("import.agent"),
              placeholder: words("import.providerPlaceholder"),
              chosen: view.provider?.instanceId ?? "",
              options: view.providers.map(({ instanceId, displayName, driver }) => ({
                id: instanceId,
                label: displayName || driver,
              })),
              choose: controller.setInstance,
            }),
            pick({
              id: "model",
              label: t("import.model"),
              placeholder: words("import.modelPlaceholder"),
              chosen: view.model?.slug ?? "",
              options: (view.provider?.models ?? []).map(({ slug, name }) => ({
                id: slug,
                label: name,
              })),
              choose: controller.setModel,
            }),
          ],
        },
        ...(view.items.length === 0
          ? []
          : [
              {
                id: "conversations",
                title:
                  view.selectedCount > 0
                    ? words("import.selected", { count: view.importableCount })
                    : t("import.conversations"),
                rows: [
                  ...view.items.flatMap((row) => conversationRows(row, isLocked)),
                  ...(view.hasNextPage
                    ? [
                        buttonRow({
                          id: "next",
                          symbol: "arrow.down.circle",
                          label: words("import.searchNext"),
                          isEnabled: !isLocked,
                          act: controller.nextPage,
                        }),
                      ]
                    : []),
                ],
              },
            ]),
      ]);
      return {
        ...page,
        intro: words("import.description", { device: now.label }),
        action: {
          label: t("import.action"),
          isBusy: view.busy,
          isEnabled: machineImportCanRun(view),
          act: controller.run,
        },
      };
    },
    subscribe: (changed) => {
      const stop = subscribeAll(
        [
          machine.subscribe,
          controller.subscribe,
          () => machine.subscribe(follow),
          // The threads store changes with every streamed word; only the projects matter here.
          (listener) => {
            let shown = readInput().projects;
            return useStore.subscribe(() => {
              const { projects } = readInput();
              if (projects === shown) return;
              shown = projects;
              follow();
              listener();
            });
          },
        ],
        changed,
      );
      follow();
      return () => {
        stop();
        controller.dispose();
      };
    },
  };
}
