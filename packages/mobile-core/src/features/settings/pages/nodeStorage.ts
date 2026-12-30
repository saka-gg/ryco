import { i18n } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { settingsDataMessages } from "@ryco/client-runtime/i18n/messages/settingsData";
import { storageSizeText } from "@ryco/client-runtime/i18n/storageSize";
import { createStorageManagementController } from "@ryco/client-runtime/state/storage";
import type { EnvironmentId } from "@ryco/contracts";
import {
  DEFAULT_STORAGE_RETENTION_POLICY,
  type StorageRetentionPolicy,
} from "@ryco/contracts/storage";
import { resolveStorageRetentionPolicy } from "@ryco/shared/storageRetention";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import { canChangeNodeSettings } from "../model/nodeSettingsTargets.ts";
import { saveNodeSharedSetting } from "../model/sharedSettingEdits.ts";
import { storageEntryLabel, storageText } from "../model/storageText.ts";
import {
  buttonRow,
  chipsRow,
  noteRow,
  plainRow,
  type PageRow,
  type PageSection,
  type SettingsCore,
} from "../page.ts";

const translate = () => i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);

const dataWords = () => i18n.translator(i18n.getSnapshot(), settingsDataMessages);

/** The same words as on the web. */
const sizeText = (
  bytes: Parameters<typeof storageSizeText>[0],
  status: Parameters<typeof storageSizeText>[1],
) => {
  const snapshot = i18n.getSnapshot();
  return storageSizeText(bytes, status, dataWords(), localeFormatters(snapshot.selection));
};

const RETENTION_DAYS: ReadonlyArray<number | null> = [null, 7, 30, 90, 365];
const LONGEST_SELECTION = 20;
/** The id of the node's own policy, which no project has. */
const NODE_SCOPE = "node";
const HISTORY_ROWS = 6;

export type NodeStoragePanel = ReturnType<typeof createNodeStoragePanel>;

/** One machine's own storage: a scan, how long finished work stays, and a reviewed cleanup. */
export function createNodeStoragePanel(
  { settings }: Pick<SettingsCore, "settings">,
  environmentId: EnvironmentId,
) {
  const { machines } = settings;
  const controller = createStorageManagementController({
    readClient: () => settings.clientOf(environmentId),
  });
  const own = createCell<{
    readonly projectId: string | null;
    readonly selected: ReadonlyArray<string>;
    readonly isSaving: boolean;
    readonly error: string | null;
  }>({ projectId: null, selected: [], isSaving: false, error: null });
  const update = (patch: Partial<ReturnType<typeof own.read>>) =>
    own.write({ ...own.read(), ...patch });

  const readMachine = () => {
    const { nodes, configs } = machines.read();
    const node = nodes.find((candidate) => candidate.environmentId === environmentId);
    const config = configs.get(environmentId);
    const isReady = node !== undefined && canChangeNodeSettings(node);
    return {
      node,
      storage: config?.settings,
      isReady,
      isSupported: isReady && config?.environment.capabilities.storageManagement === true,
    };
  };
  let wasSupported: boolean | null = null;
  const follow = () => {
    const { isSupported } = readMachine();
    if (isSupported === wasSupported) return;
    wasSupported = isSupported;
    controller.setReady(isSupported);
  };

  const save = async (next: StorageRetentionPolicy | null) => {
    const { projectId, isSaving } = own.read();
    if (isSaving || (projectId === null && next === null)) return;
    controller.invalidatePreview();
    update({ isSaving: true, error: null, selected: [] });
    try {
      // A project's policy stays on its machine; the machine's own is a shared setting.
      if (projectId !== null) {
        await settings.writeMachine(environmentId, {
          projectStorageRetention: { [projectId]: next },
        });
      } else if (next !== null) {
        await saveNodeSharedSetting({
          runtime: settings.sharedSettings,
          targets: machines.read().targets,
          environmentId,
          key: "storageRetention",
          value: next,
        });
      }
    } catch (error) {
      update({
        error: error instanceof Error ? error.message : translate()("nodeStorage.saveFailed"),
      });
    } finally {
      update({ isSaving: false });
    }
  };

  const id = (name: string) => `${environmentId}.storage.${name}`;

  const policyRows = (isEnabled: boolean): ReadonlyArray<PageRow> => {
    const t = translate();
    const { projectId } = own.read();
    const { storage } = readMachine();
    const hasOwn = projectId !== null && Boolean(storage?.projectStorageRetention[projectId]);
    const policy = storage
      ? resolveStorageRetentionPolicy(storage, projectId)
      : DEFAULT_STORAGE_RETENTION_POLICY;
    return [
      noteRow(
        id("policy"),
        projectId === null
          ? t("nodeStorage.nodePolicy")
          : hasOwn
            ? t("nodeStorage.projectPolicy")
            : t("nodeStorage.inheritedPolicy"),
      ),
      buttonRow({
        id: id("automatic"),
        label: t("nodeStorage.automatic"),
        value: policy.automatic ? t("nodeStorage.on") : t("nodeStorage.off"),
        isEnabled,
        confirm: policy.automatic
          ? null
          : {
              title: t("nodeStorage.enableQuestion"),
              message: t("nodeStorage.enableDetail"),
              confirmLabel: t("nodeStorage.enable"),
            },
        act: () =>
          save(
            policy.automatic
              ? { ...policy, automatic: false }
              : {
                  ...policy,
                  automatic: true,
                  completedWorktreeDays: policy.completedWorktreeDays ?? 30,
                },
          ),
      }),
      ...(
        [
          ["completedWorktreeDays", t("nodeStorage.checkouts")],
          ["temporaryDataDays", t("nodeStorage.staging")],
        ] as const
      ).map(([field, label]) =>
        buttonRow({
          id: id(field),
          label,
          value:
            policy[field] === null
              ? t("nodeStorage.forever")
              : t("nodeStorage.days", { days: policy[field] }),
          detail: t("nodeStorage.cycle"),
          isEnabled,
          act: () =>
            save({
              ...policy,
              [field]:
                RETENTION_DAYS[
                  (RETENTION_DAYS.indexOf(policy[field]) + 1) % RETENTION_DAYS.length
                ] ?? null,
            }),
        }),
      ),
      ...(hasOwn
        ? [
            buttonRow({
              id: id("inherit"),
              label: t("nodeStorage.inherit"),
              isEnabled,
              act: () => save(null),
            }),
          ]
        : []),
    ];
  };

  const inventoryRows = (isEnabled: boolean): ReadonlyArray<PageRow> => {
    const t = translate();
    const format = localeFormatters(i18n.getSnapshot().selection);
    const words = dataWords();
    const { snapshot } = controller.getSnapshot();
    if (snapshot === null) return [];
    const { projectId, selected } = own.read();
    const { nextCursor } = snapshot;
    return [
      noteRow(
        id("scan-note"),
        snapshot.truncated ? t("nodeStorage.scanLimited") : t("nodeStorage.sizes"),
      ),
      chipsRow({
        id: id("scope"),
        label: t("nodeStorage.scope"),
        isEnabled,
        choices: [
          { id: NODE_SCOPE, label: t("nodeStorage.nodeDefault"), projectId: null },
          ...snapshot.entries.filter((entry) => entry.category === "repository"),
        ].map((entry) => ({
          id: entry.projectId ?? NODE_SCOPE,
          label: entry.label,
          isSelected: entry.projectId === projectId,
        })),
        choose: (choice) => {
          update({ projectId: choice === NODE_SCOPE ? null : choice, selected: [] });
          controller.invalidatePreview();
        },
      }),
      ...policyRows(isEnabled),
      ...snapshot.entries
        .filter((entry) => projectId === null || entry.projectId === projectId)
        .map((entry) => {
          const isSelected = selected.includes(entry.id);
          return buttonRow({
            id: id(`entry.${entry.id}`),
            label: `${isSelected ? "✓ " : ""}${storageEntryLabel(entry, t)}`,
            value: sizeText(entry.bytes, entry.sizeStatus),
            detail: `${words(`category.${entry.category}`)} · ${storageText(entry.reason, t)}${entry.path ? `\n${entry.path}` : ""}`,
            isEnabled: isEnabled && entry.eligible,
            act: () =>
              update({
                selected: isSelected
                  ? selected.filter((other) => other !== entry.id)
                  : [...selected, entry.id].slice(0, LONGEST_SELECTION),
              }),
          });
        }),
      ...(nextCursor
        ? [
            buttonRow({
              id: id("next"),
              label: t("nodeStorage.nextPage"),
              isEnabled,
              act: () => {
                update({ selected: [] });
                return controller.scan(undefined, nextCursor);
              },
            }),
          ]
        : []),
      buttonRow({
        id: id("preview"),
        label: t("nodeStorage.preview", { count: selected.length }),
        isEnabled: isEnabled && selected.length > 0,
        act: () => controller.preview(selected),
      }),
      noteRow(
        id("history"),
        [
          t("nodeStorage.retention"),
          ...snapshot.history.slice(0, HISTORY_ROWS).map((sample) =>
            t("nodeStorage.sample", {
              when: format.date(sample.sampledAt, "dateTime"),
              size: sizeText(
                sample.measuredBytes,
                sample.incompleteEntries ? "bounded" : "complete",
              ),
              count: sample.incompleteEntries,
            }),
          ),
        ].join("\n"),
      ),
    ];
  };

  const previewRows = (isEnabled: boolean): ReadonlyArray<PageRow> => {
    const t = translate();
    const format = localeFormatters(i18n.getSnapshot().selection);
    const { preview } = controller.getSnapshot();
    if (preview === null) return [];
    return [
      noteRow(id("review"), t("nodeStorage.review"), { tone: "plain" }),
      ...preview.entries.map((entry) =>
        noteRow(
          id(`review.${entry.id}`),
          `${entry.path} · ${sizeText(entry.bytes, entry.sizeStatus)}`,
          { tone: "plain" },
        ),
      ),
      noteRow(
        id("expires"),
        t("nodeStorage.expires", { time: format.date(preview.expiresAt, "timeWithSeconds") }),
      ),
      buttonRow({
        // Names the review, so an answer to an older one deletes nothing.
        id: id(`delete.${preview.token}`),
        label: t("nodeStorage.delete"),
        isDestructive: true,
        isEnabled,
        confirm: {
          title: t("nodeStorage.deleteQuestion"),
          message: t("nodeStorage.deleteDetail"),
          confirmLabel: t("nodeStorage.deleteConfirm"),
        },
        act: () => controller.execute(true),
      }),
      buttonRow({
        id: id("cancel"),
        label: t("nodeStorage.cancel"),
        isEnabled,
        act: () => {
          controller.invalidatePreview();
          update({ selected: [] });
        },
      }),
    ];
  };

  return {
    subscribe: (changed: () => void) => {
      follow();
      return subscribeAll(
        [controller.subscribe, own.subscribe, () => machines.subscribe(follow)],
        changed,
      );
    },
    section: (): PageSection | null => {
      const t = translate();
      const { node, isReady, isSupported } = readMachine();
      if (node === undefined) return null;
      const state = controller.getSnapshot();
      const { isSaving, error } = own.read();
      const isEnabled = isSupported && !isSaving && !state.busy;
      const failure = state.error ?? error;
      return {
        id: id("section"),
        title: t("nodeStorage.title", { machine: node.label }),
        rows: [
          buttonRow({
            id: id("scan"),
            label: state.busy ? t("nodeStorage.working") : t("nodeStorage.scan"),
            detail: isReady ? t("nodeStorage.scanDetail") : t("nodeStorage.notReady"),
            isEnabled,
            act: () => {
              update({ selected: [] });
              return controller.scan();
            },
          }),
          ...inventoryRows(isEnabled),
          ...previewRows(isEnabled),
          ...(failure === null
            ? []
            : [noteRow(id("error"), storageText(failure, t), { tone: "danger" })]),
          ...(state.result?.results ?? []).map((result) =>
            plainRow({
              id: id(`result.${result.id}`),
              label: `${dataWords()(`result.${result.status}`)}: ${storageText(result.detail, t)}`,
            }),
          ),
        ],
      };
    },
  };
}
