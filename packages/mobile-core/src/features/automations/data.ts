// What every Automations screen reads: the owner's machines, their projects and what each
// project's schedules were at last. Kept up to date only while a screen is open.
import { useAgentControlStore } from "@ryco/client-runtime/state/agentControl";
import {
  AUTOMATION_COMMAND_UNCONFIRMED,
  AUTOMATION_DECISION_UNCONFIRMED,
  type AutomationCommandDraft,
} from "@ryco/client-runtime/state/automations/commands";
import {
  automationCheckoutKey,
  type AutomationCheckoutRef,
} from "@ryco/client-runtime/state/automations/projectCounts";
import {
  selectProjectsAcrossEnvironments,
  isThreadHiddenWhileSharing,
  selectSidebarThreadsAcrossEnvironments,
  threadTitleWhileSharing,
  useStore,
  type SharingPrivacy,
} from "@ryco/client-runtime/state/threads";
import type { AgentControlProposalView } from "@ryco/contracts";
import { AgentControlAutomationId, AgentControlProposalId } from "@ryco/contracts/agent-control";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { AGENT_CONTROL_CHATS_AUTOMATION_PROJECT_ID } from "@ryco/contracts/automation-scope";
import { excludeChatProjects } from "@ryco/shared/projectKind";

import { i18n } from "@ryco/client-runtime/i18n";

import { createCell, createShared, derived, every, subscribeAll } from "../../bridge/source.ts";
import { readEnvironmentMutationReady } from "../../connection/environmentMutationReady.ts";
import type { PhoneCore } from "../../runtime.ts";
import { nodeConnected, nodeSettingsRoleAllows } from "../settings/model/nodeSettingsTargets.ts";
import { threadServices } from "../thread/services.ts";
import { scheduleAccessOf } from "./model/scheduleAccess.ts";
import {
  buildScheduledList,
  type ScheduledCheckoutRef,
  type ScheduledFilter,
} from "./model/scheduledModel.ts";
import {
  createScheduledRuntime,
  SCHEDULE_RECONNECT,
  type ScheduleActionResult,
} from "./runtime.ts";
import { readAutomationWords } from "./words.ts";

/** One automation, as the bridge names it. */
export interface AutomationReference {
  readonly environmentId: string;
  readonly projectId: string;
  readonly automationId: string;
}

const CLOCK_MS = 30_000;
/** What moves without a proposal, such as a run that starts without asking, is caught by this. */
const SWEEP_MS = 5 * 60_000;
/** How long an answer waits for what the machine says after it. */
const SETTLE_MS = 8_000;

const CHATS_SCOPE = ProjectId.make(AGENT_CONTROL_CHATS_AUTOMATION_PROJECT_ID);

type Nodes = ReturnType<PhoneCore["settings"]["machines"]["read"]>["nodes"];
type Configs = ReturnType<PhoneCore["settings"]["machines"]["read"]>["configs"];

export function createAutomationsData(core: PhoneCore) {
  const { machines, apiOf, sharingMode } = core.settings;
  const { agentControl } = threadServices(core);
  const runtime = createScheduledRuntime({
    readEnvironmentApi: apiOf,
    readEnvironmentMutationReady,
    newId: () => core.platform.randomUUID(),
  });

  const clock = createCell(Date.now());
  /** Where a switch was put, until the machine says so itself; by row. */
  const wanted = createCell<ReadonlyMap<string, boolean>>(new Map());
  /** Proposals whose answer is on its way. */
  const deciding = createCell<ReadonlySet<string>>(new Set());
  /** Automations this phone cancelled: the machine leaves them out of what it says from then on. */
  const cancelled = createCell<ReadonlySet<string>>(new Set());

  const checkoutsOf = derived(
    (input: {
      readonly nodes: Nodes;
      readonly configs: Configs;
      readonly projects: ReturnType<typeof selectProjectsAcrossEnvironments>;
      readonly language: ReturnType<typeof i18n.getSnapshot>;
    }) => {
      const { own } = readAutomationWords();
      const owned = input.nodes.filter(
        (node) =>
          nodeSettingsRoleAllows(node.role) &&
          input.configs.get(node.environmentId)?.settings.agentControl.enabled !== false,
      );
      return {
        nodes: owned,
        /** Machines of the person's own that could have automations, but not as they are set. */
        switchedOff: input.nodes.filter(
          (node) =>
            nodeSettingsRoleAllows(node.role) && nodeConnected(node) && !owned.includes(node),
        ),
        checkouts: owned.flatMap((node): ScheduledCheckoutRef[] => {
          const place = { environmentId: node.environmentId, machineLabel: node.label };
          const projects = excludeChatProjects(
            input.projects.filter((project) => project.environmentId === node.environmentId),
          ).map((project) => ({ ...place, projectId: project.id, projectName: project.name }));
          return input.configs.get(node.environmentId)?.chatAutomations === true
            ? [...projects, { ...place, projectId: CHATS_SCOPE, projectName: own("projects.none") }]
            : projects;
        }),
      };
    },
  );

  const readCheckouts = () => {
    const { nodes, configs } = machines.read();
    return checkoutsOf({
      nodes,
      configs,
      projects: selectProjectsAcrossEnvironments(useStore.getState()),
      language: i18n.getSnapshot(),
    });
  };
  const connectedCheckouts = () => {
    const { nodes, checkouts } = readCheckouts();
    const connected = new Set(nodes.filter(nodeConnected).map((node) => node.environmentId));
    return checkouts.filter((checkout) => connected.has(checkout.environmentId));
  };

  const chatsOf = derived(
    (input: {
      readonly threads: ReturnType<typeof selectSidebarThreadsAcrossEnvironments>;
      readonly privacy: SharingPrivacy;
    }) =>
      input.threads.map((thread) => ({
        ...thread,
        title: threadTitleWhileSharing(thread, input.privacy),
        isHidden: isThreadHiddenWhileSharing(thread, input.privacy),
      })),
  );
  const queuesOf = derived(
    (queues: ReturnType<typeof useAgentControlStore.getState>["queueByEnvironmentId"]) =>
      new Map<EnvironmentId, ReadonlyArray<AgentControlProposalView>>(
        Object.entries(queues).map(([id, queue]) => [
          EnvironmentId.make(id),
          Object.values(queue.proposalsById),
        ]),
      ),
  );

  const read = () => ({
    ...readCheckouts(),
    ...runtime.entries.read(),
    queues: queuesOf(useAgentControlStore.getState().queueByEnvironmentId),
    dismissed: runtime.dismissed.read(),
    wanted: wanted.read(),
    deciding: deciding.read(),
    cancelled: cancelled.read(),
    nowMs: clock.read(),
    words: readAutomationWords(),
  });
  type Data = ReturnType<typeof read>;

  /** What the open screens need from the machines. */
  function sync() {
    let lookedUp = "";
    let asked = "";
    let askedAt = 0;
    /** The machines that answered at the last look; null before the first. */
    let known: ReadonlySet<EnvironmentId> | null = null;
    const retained = new Map<EnvironmentId, () => void>();
    const run = () => {
      const { nodes, checkouts } = readCheckouts();
      const keyOf = (refs: ReadonlyArray<AutomationCheckoutRef>) =>
        refs.map((ref) => automationCheckoutKey(ref.environmentId, ref.projectId)).join("|");
      const all = keyOf(checkouts);
      if (all !== lookedUp) {
        lookedUp = all;
        runtime.loadSavedScheduled(checkouts);
      }
      const reachable = new Set(nodes.filter(nodeConnected).map((node) => node.environmentId));
      for (const [id, release] of retained) {
        if (reachable.has(id)) continue;
        retained.delete(id);
        release();
      }
      for (const id of reachable) {
        if (!retained.has(id)) retained.set(id, agentControl.retain(id));
      }
      const connected = checkouts.filter((checkout) => reachable.has(checkout.environmentId));
      // One that came back may have changed meanwhile, however young its last answer is.
      const back = known;
      known = reachable;
      const returned = connected.filter((each) => back !== null && !back.has(each.environmentId));
      if (returned.length > 0) runtime.requestScheduled(returned, { fresh: true });
      const key = keyOf(connected);
      if (key !== asked || Date.now() - askedAt >= SWEEP_MS) {
        asked = key;
        askedAt = Date.now();
        runtime.requestScheduled(connected);
      }
    };
    return {
      run,
      stop: () => {
        for (const release of retained.values()) release();
        retained.clear();
      },
    };
  }

  const subscribe = createShared((listener) => {
    const syncing = sync();
    clock.write(Date.now());
    syncing.run();
    const stop = subscribeAll(
      [
        (changed) =>
          subscribeAll(
            [
              machines.subscribe,
              (moved) =>
                useStore.subscribe((state, before) => {
                  // Only the projects count here, never a chat's stream.
                  const projects = selectProjectsAcrossEnvironments(state);
                  const known = selectProjectsAcrossEnvironments(before);
                  if (
                    projects.length !== known.length ||
                    projects.some((project, index) => project !== known[index])
                  )
                    moved();
                }),
            ],
            () => {
              syncing.run();
              changed();
            },
          ),
        (changed) =>
          every(CLOCK_MS)(() => {
            clock.write(Date.now());
            syncing.run();
            changed();
          }),
        runtime.entries.subscribe,
        (changed) => useAgentControlStore.subscribe(changed),
        runtime.dismissed.subscribe,
        wanted.subscribe,
        deciding.subscribe,
        cancelled.subscribe,
        i18n.subscribe,
      ],
      listener,
    );
    return () => {
      stop();
      syncing.stop();
    };
  });

  const list = (data: Data, filter: ScheduledFilter) =>
    buildScheduledList({
      checkouts: data.checkouts,
      entries: data.entries,
      queues: data.queues,
      dismissed: data.dismissed,
      filter,
      nowMs: data.nowMs,
    });

  const refOf = (reference: AutomationReference) => ({
    environmentId: EnvironmentId.make(reference.environmentId),
    projectId: ProjectId.make(reference.projectId),
    automationId: AgentControlAutomationId.make(reference.automationId),
  });

  /** One automation with its project's others, or null where there is none (yet). */
  function find(data: Data, reference: AutomationReference) {
    const { environmentId, projectId, automationId } = refOf(reference);
    const { rows } = list(data, { environmentId, projectId });
    const shown = rows.find((row) => row.item.row.id === automationId);
    if (shown === undefined) return null;
    const entry = data.entries.get(automationCheckoutKey(environmentId, projectId));
    return {
      key: shown.key,
      row: shown.item.row,
      rows: rows.map((row) => row.item.row),
      snapshot: entry?.status === "ready" ? entry.snapshot : null,
    };
  }

  const idOf = (
    reference: Pick<AutomationReference, "environmentId"> & { automationId: unknown },
  ) => JSON.stringify([reference.environmentId, reference.automationId]);

  /** What stands in for an automation `find` has not: it may still come, or it is not there. */
  function absence(
    data: Data,
    reference: Omit<AutomationReference, "automationId"> & {
      readonly automationId: string | null;
    },
  ): {
    readonly loading: string | null;
    readonly missing: { readonly title: string; readonly detail: string } | null;
  } {
    const { own } = data.words;
    const missing = (title: string, detail: string) => ({
      loading: null,
      missing: { title, detail },
    });
    const gone = data.cancelled.has(idOf(reference))
      ? missing(own("detail.cancelledTitle"), own("detail.cancelledDetail"))
      : missing(own("detail.missingTitle"), own("detail.missingDetail"));
    const environmentId = EnvironmentId.make(reference.environmentId);
    const node = data.nodes.find((each) => each.environmentId === environmentId);
    if (node === undefined) {
      const off = data.switchedOff.find((each) => each.environmentId === environmentId);
      return off === undefined
        ? gone
        : missing(own("empty.offTitle"), own("empty.offDetail", { machines: off.label }));
    }
    const entry = data.entries.get(
      automationCheckoutKey(environmentId, ProjectId.make(reference.projectId)),
    );
    if (!nodeConnected(node))
      return entry?.status === "ready"
        ? gone
        : missing(own("detail.awayTitle", { machine: node.label }), own("detail.awayDetail"));
    const isListed = data.checkouts.some(
      (each) => each.environmentId === environmentId && each.projectId === reference.projectId,
    );
    const isProjectGone =
      !isListed && data.checkouts.some((each) => each.environmentId === environmentId);
    if (isProjectGone) return gone;
    // Nothing read yet, or only what was saved before.
    if (entry === undefined || data.loading)
      return { loading: own("editor.loading"), missing: null };
    return entry.status === "ready"
      ? gone
      : missing(own("empty.unavailableTitle"), own("empty.unavailableDetail"));
  }

  /** Whether the person may change this machine's automations, and why not. */
  function access(data: Pick<Data, "nodes" | "words">, environmentId: string) {
    const node = data.nodes.find((each) => each.environmentId === environmentId);
    const { editable } = scheduleAccessOf(node);
    const { own } = data.words;
    return {
      editable,
      reason: editable
        ? null
        : node === undefined
          ? own("reason.unknown")
          : nodeSettingsRoleAllows(node.role)
            ? own("reason.connect")
            : own("reason.owner"),
    };
  }

  /** The app's own sentences in the person's language; the machine's stay as they are. */
  function translated(result: ScheduleActionResult): ScheduleActionResult {
    if (result.ok) return result;
    const { own } = readAutomationWords();
    if (result.error === SCHEDULE_RECONNECT) return { ok: false, error: own("reason.connect") };
    return result.error === AUTOMATION_COMMAND_UNCONFIRMED ||
      result.error === AUTOMATION_DECISION_UNCONFIRMED
      ? { ok: false, error: own("error.unconfirmed") }
      : result;
  }

  /** Resolves once `isDone`, or after a while: nobody waits for a machine that went away. */
  function settled(isDone: () => boolean): Promise<void> {
    if (isDone()) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        stop();
        resolve();
      };
      const timer = setTimeout(finish, SETTLE_MS);
      const stop = subscribe(() => {
        if (isDone()) finish();
      });
    });
  }

  return {
    read,
    subscribe,
    list,
    find,
    absence,
    access,
    settled,
    dismiss: (ids: ReadonlyArray<string>) => {
      runtime.dismissScheduleProposals(ids.map((id) => AgentControlProposalId.make(id)));
    },
    async refresh() {
      runtime.requestScheduled(connectedCheckouts(), { fresh: true });
      await settled(() => !runtime.entries.read().loading);
    },
    send: async (
      environmentId: string,
      draft: AutomationCommandDraft,
    ): Promise<ScheduleActionResult> =>
      translated(await runtime.sendScheduleCommand(EnvironmentId.make(environmentId), draft)),
    async decide(
      reference: AutomationReference,
      proposalId: AgentControlProposalId,
      isApproved: boolean,
    ): Promise<ScheduleActionResult> {
      const { environmentId, projectId } = refOf(reference);
      const isCancel = find(read(), reference)?.row.proposal?.kind === "cancel";
      if (deciding.read().has(proposalId)) return { ok: true };
      deciding.write(new Set([...deciding.read(), proposalId]));
      try {
        const result = translated(
          await runtime.decideScheduleProposal({
            environmentId,
            projectId,
            proposalId,
            decision: isApproved ? "accept" : "reject",
          }),
        );
        if (result.ok && isApproved && isCancel)
          cancelled.write(new Set([...cancelled.read(), idOf(reference)]));
        // The buttons stay off until the card is gone, so that nobody answers twice.
        if (result.ok) {
          await settled(() => {
            const queue = read().queues.get(environmentId) ?? [];
            const known = queue.find((each) => each.proposalId === proposalId);
            const isOpen = known?.status === "pending-user-approval";
            return !isOpen && !runtime.entries.read().loading;
          });
        }
        return result;
      } finally {
        deciding.write(new Set([...deciding.read()].filter((id) => id !== proposalId)));
      }
    },
    /** Shows a switch where the person put it while `work` runs. */
    async whileWanted<Result>(key: string, isOn: boolean, work: () => Promise<Result>) {
      wanted.write(new Map([...wanted.read(), [key, isOn]]));
      try {
        return await work();
      } finally {
        wanted.write(new Map([...wanted.read()].filter(([known]) => known !== key)));
      }
    },
    /** Every chat. One that sharing mode hides has no title of its own and is not offered. */
    threads: () =>
      chatsOf({
        threads: selectSidebarThreadsAcrossEnvironments(useStore.getState()),
        privacy: sharingMode.privacy(),
      }),
    subscribeThreads: (listener: () => void) =>
      subscribeAll([(changed) => useStore.subscribe(changed), sharingMode.subscribe], listener),
    settingsOf: (environmentId: string) =>
      machines.read().configs.get(EnvironmentId.make(environmentId))?.settings,
    providersOf: (environmentId: string) =>
      machines.read().configs.get(EnvironmentId.make(environmentId))?.providers ?? [],
  };
}

export type AutomationsData = ReturnType<typeof createAutomationsData>;
export type AutomationsSnapshot = ReturnType<AutomationsData["read"]>;
export type FoundAutomation = NonNullable<ReturnType<AutomationsData["find"]>>;
