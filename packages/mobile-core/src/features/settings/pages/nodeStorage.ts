import { createStorageManagementController } from "@ryco/client-runtime/state/storage";
import type { EnvironmentId } from "@ryco/contracts";
import {
  DEFAULT_STORAGE_RETENTION_POLICY,
  type StorageRetentionPolicy,
} from "@ryco/contracts/storage";
import { formatStorageSize, resolveStorageRetentionPolicy } from "@ryco/shared/storageRetention";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import { canChangeNodeSettings } from "../model/nodeSettingsTargets.ts";
import { saveNodeSharedSetting } from "../model/sharedSettingEdits.ts";
import {
  buttonRow,
  chipsRow,
  noteRow,
  plainRow,
  type PageRow,
  type PageSection,
  type SettingsCore,
} from "../page.ts";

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
        error: error instanceof Error ? error.message : "Could not save retention policy.",
      });
    } finally {
      update({ isSaving: false });
    }
  };

  const id = (name: string) => `${environmentId}.storage.${name}`;

  const policyRows = (isEnabled: boolean): ReadonlyArray<PageRow> => {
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
          ? "Node default policy"
          : hasOwn
            ? "Project policy"
            : "Inherited node policy",
      ),
      buttonRow({
        id: id("automatic"),
        label: "Automatic cleanup",
        value: policy.automatic ? "On" : "Off",
        isEnabled,
        confirm: policy.automatic
          ? null
          : {
              title: "Enable automatic cleanup?",
              message:
                "This node will remove qualifying archived, stopped, unshared Ryco-owned checkouts, with their dependency folders such as node_modules, after the retention period. Messages, branches and usage history remain. Uncommitted and untracked work, .env and other ignored files, submodules, archives and credentials stay protected.",
              confirmLabel: "Enable cleanup",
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
          ["completedWorktreeDays", "Completed checkouts"],
          ["temporaryDataDays", "Completed staging data"],
        ] as const
      ).map(([field, label]) =>
        buttonRow({
          id: id(field),
          label,
          value: policy[field] === null ? "Keep forever" : `${policy[field]} days`,
          detail: "Tap to cycle: forever, 7, 30, 90, 365 days.",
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
              label: "Use node retention policy",
              isEnabled,
              act: () => save(null),
            }),
          ]
        : []),
    ];
  };

  const inventoryRows = (isEnabled: boolean): ReadonlyArray<PageRow> => {
    const { snapshot } = controller.getSnapshot();
    if (snapshot === null) return [];
    const { projectId, selected } = own.read();
    const { nextCursor } = snapshot;
    return [
      noteRow(
        id("scan-note"),
        snapshot.truncated
          ? "Scan budget reached. Lower bounds and unavailable sizes are labelled."
          : "Sizes are apparent bytes.",
      ),
      chipsRow({
        id: id("scope"),
        label: "Storage of",
        isEnabled,
        choices: [
          { id: NODE_SCOPE, label: "Node default", projectId: null },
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
            label: `${isSelected ? "✓ " : ""}${entry.label}`,
            value: formatStorageSize(entry.bytes, entry.sizeStatus),
            detail: `${entry.category} · ${entry.reason}${entry.path ? `\n${entry.path}` : ""}`,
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
              label: "Next inventory page",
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
        label: `Preview cleanup (${selected.length})`,
        isEnabled: isEnabled && selected.length > 0,
        act: () => controller.preview(selected),
      }),
      noteRow(
        id("history"),
        [
          "Hourly retention preserves branches and history. Abandoned worktrees have a 24-hour grace period. Temporary cleanup covers only completed Ryco staging allocations.",
          ...snapshot.history
            .slice(0, HISTORY_ROWS)
            .map(
              (sample) =>
                `${new Date(sample.sampledAt).toLocaleString()} · ${formatStorageSize(
                  sample.measuredBytes,
                  sample.incompleteEntries ? "bounded" : "complete",
                )} · ${sample.incompleteEntries} incomplete entries`,
            ),
        ].join("\n"),
      ),
    ];
  };

  const previewRows = (isEnabled: boolean): ReadonlyArray<PageRow> => {
    const { preview } = controller.getSnapshot();
    if (preview === null) return [];
    return [
      noteRow(id("review"), "Review cleanup", { tone: "plain" }),
      ...preview.entries.map((entry) =>
        noteRow(
          id(`review.${entry.id}`),
          `${entry.path} · ${formatStorageSize(entry.bytes, entry.sizeStatus)}`,
          { tone: "plain" },
        ),
      ),
      noteRow(
        id("expires"),
        `Expires ${new Date(preview.expiresAt).toLocaleTimeString()}. The server rechecks every path before removal.`,
      ),
      buttonRow({
        // Names the review, so an answer to an older one deletes nothing.
        id: id(`delete.${preview.token}`),
        label: "Delete reviewed data",
        isDestructive: true,
        isEnabled,
        confirm: {
          title: "Delete reviewed data?",
          message:
            "This removes the listed checkouts/data and cannot be undone. Branches, messages and usage history remain.",
          confirmLabel: "Delete",
        },
        act: () => controller.execute(true),
      }),
      buttonRow({
        id: id("cancel"),
        label: "Cancel cleanup",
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
      const { node, isReady, isSupported } = readMachine();
      if (node === undefined) return null;
      const state = controller.getSnapshot();
      const { isSaving, error } = own.read();
      const isEnabled = isSupported && !isSaving && !state.busy;
      const failure = state.error ?? error;
      return {
        id: id("section"),
        title: `Node storage · ${node.label}`,
        rows: [
          buttonRow({
            id: id("scan"),
            label: state.busy ? "Working…" : "Scan storage",
            detail: isReady
              ? "Bounded on-demand scan of this node. No startup scan."
              : "Connect as the node owner and wait for synchronization.",
            isEnabled,
            act: () => {
              update({ selected: [] });
              return controller.scan();
            },
          }),
          ...inventoryRows(isEnabled),
          ...previewRows(isEnabled),
          ...(failure === null ? [] : [noteRow(id("error"), failure, { tone: "danger" })]),
          ...(state.result?.results ?? []).map((result) =>
            plainRow({
              id: id(`result.${result.id}`),
              label: `${result.status}: ${result.detail}`,
            }),
          ),
        ],
      };
    },
  };
}
