import { i18n } from "@ryco/client-runtime/i18n";
import { mobileGitMessages } from "@ryco/client-runtime/i18n/messages/mobileGit";
import { mobileVoiceMessages } from "@ryco/client-runtime/i18n/messages/mobileVoice";
import { mobileTerminalMessages } from "@ryco/client-runtime/i18n/messages/mobileTerminal";
import { listThreadLifecycleActions } from "@ryco/client-runtime/state/lifecycle";
import {
  deriveUsageLimitBanner,
  deriveUsageLimitHandoffTarget,
  failedTurnNotice,
  resolveThreadWorkspacePullRequestLink,
  restartInterruptionNotice,
  usageLimitBannerDescription,
} from "@ryco/client-runtime/state/threads";

import { CONTINUE_ELSEWHERE_COPY } from "@ryco/client-runtime/state/threads/continueElsewhere";
import { continueElsewhereBlockedReason } from "@ryco/client-runtime/state/threads/continueElsewhereView";
import { useDeviceStateStore } from "@ryco/client-runtime/state/device";
import { isChatProject } from "@ryco/shared/projectKind";
import { useAgentControlStore } from "@ryco/client-runtime/state/agentControl";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import { latestReply } from "../voice/model/latestReply.ts";
import { createThreadAgents, parentOf } from "./agents.ts";
import { goalEntry } from "./goal.ts";
import { watchEntry } from "./pullRequestWatch.ts";
import { createForkableReplies } from "./forkOffer.ts";
import { projectToolsText } from "../../i18n/projectTools.ts";
import type { threadContract, ThreadParams, WireBanner, WireMenuSection } from "./contract.ts";
import { buildThreadAgentsEntry } from "./model/threadAgentsSheetModel.ts";
import { displayedThreadTitle } from "./model/optimisticThreadActionsModel.ts";
import { chatFolderForThreadDelete, threadDeleteConfirmation } from "./model/threadDeleteModel.ts";
import {
  buildThreadSettlementModel,
  firstThreadSettlementEntry,
  threadErrorBannerMessage,
  threadHeaderSettlement,
  threadWorkspaceTools,
  visibleFailedTurnNotice,
} from "./model/threadDetailModel.ts";
import {
  buildThreadHeaderMenu,
  type ThreadHeaderMenuAction,
} from "./model/threadHeaderMenuModel.ts";
import { buildThreadHeaderModel, type ThreadHeaderModel } from "./model/threadHeaderModel.ts";
import { createThreadTimelineBuilder } from "./model/threadTimelineModel.ts";
import { createThreadReader, type ThreadReader, type ThreadView } from "./reader.ts";
import type { PendingBannerAction, ThreadServices } from "./services.ts";
import { threadTexts } from "./texts.ts";
import { TEMPORARY_SUBJECT, temporaryBanner, temporaryTexts } from "./temporary.ts";

type HeaderTopic = (typeof threadContract)["topics"]["header"];
type HeaderState = HeaderTopic["state"]["Type"];
type MenuItem = WireMenuSection["items"][number];
type BannerAction = WireBanner["actions"][number];

/** The longest delay a timer takes; a later moment arms again on the way. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

const STATUS_TONES: Record<ThreadHeaderModel["statusLabel"], HeaderState["statusTone"]> = {
  Running: "working",
  "Needs approval": "attention",
  "Input needed": "attention",
  Ready: "ready",
  Archived: "muted",
  Offline: "muted",
  Stopping: "muted",
};

const EMPTY_HEADER = {
  title: "",
  projectId: null,
  projectLabel: "",
  worktreeLabel: "",
  branchLabel: null,
  statusLabel: "",
  statusTone: "muted",
  accessibilityLabel: "",
  badge: null,
  filesAvailable: false,
  reviewAvailable: false,
  sourceControl: null,
  scriptsAvailable: false,
  notesAvailable: false,
  worktreeId: null,
  terminalLabel: null,
  menu: [],
  agents: null,
  goal: null,
  watch: null,
  parent: null,
  forkMessageId: null,
  copyReference: "",
  deleteConfirmation: { title: "", message: "" },
} as const;

/** This app's name for a menu action, or null for one whose screen it does not have yet. */
function menuItemId(
  action: ThreadHeaderMenuAction,
  model: ThreadHeaderModel,
): MenuItem["id"] | null {
  switch (action.id) {
    case "find":
    case "artifacts":
    case "side-chat":
    case "fork":
    case "rename":
    case "add-task":
    case "copy-reference":
    case "copy-task-id":
    case "compact":
    case "stop-session":
    case "delete":
    case "device":
    case "devices":
    case "servers":
    case "scripts":
    case "notes":
    case "continue-elsewhere":
    case "copy-project":
    case "keep-temporary":
      return action.id;
    case "settlement":
      return model.settlementAction?.kind ?? null;
    case "archive":
      return model.moreActions.includes("archive") ? "archive" : "unarchive";
    default:
      return null;
  }
}

function menuItems(
  actions: ReadonlyArray<ThreadHeaderMenuAction>,
  model: ThreadHeaderModel,
): ReadonlyArray<MenuItem> {
  return actions.flatMap((action) => {
    const id = menuItemId(action, model);
    return id === null
      ? []
      : [
          {
            id,
            title: action.id === "side-chat" ? threadTexts.read()("side.title") : action.title,
            subtitle: action.subtitle ?? null,
            icon: action.icon,
            destructive: action.destructive === true,
            enabled: action.disabled !== true,
          },
        ];
  });
}

/** The banner's Keep and the menu's are one: what one is allowed or waits for, the other is. */
const keepItem = (item: MenuItem, banner: WireBanner | undefined): MenuItem => ({
  ...item,
  title: temporaryTexts()("keep.action"),
  enabled: banner?.actions.some(({ id, enabled }) => id === "keep" && enabled) === true,
});

/** Reading aloud needs no machine: the reply is here. */
function readAloudItems({ thread }: ThreadView): ReadonlyArray<MenuItem> {
  if (!thread || latestReply(thread.messages) === null) return [];
  return [
    {
      id: "read-aloud",
      title: i18n.translator(i18n.getSnapshot(), mobileVoiceMessages)("read.startLatest"),
      subtitle: null,
      icon: "speaker.wave.2",
      destructive: false,
      enabled: true,
    },
  ];
}

type PendingBanner = "failed-turn" | "temporary" | "usage-limit";
export const bannerKey = (threadKey: string, banner: PendingBanner) => `${threadKey}\n${banner}`;

/**
 * One failure of a turn. The session's stamp belongs to it: when the next start fails too, the
 * same turn is still the last one, and Continue has to be offered again.
 */
export const failedTurnSubject = (
  thread: { readonly session: { readonly updatedAt: string } | null },
  turnId: string,
) => `${turnId}\n${thread.session?.updatedAt ?? ""}`;

/** The chat's header as the topic shows it and the commands check it. */
export function createThreadHeader(services: ThreadServices, reader: ThreadReader) {
  const buildTimeline = createThreadTimelineBuilder();
  const { overlays } = services;
  const forkable = createForkableReplies(services, reader);

  const settlementOf = derived(
    (input: {
      readonly environment: ThreadView["environment"];
      readonly project: ThreadView["project"];
      readonly summary: ThreadView["summary"];
      readonly worktrees: ThreadView["worktrees"];
      /** Changes when time alone may have changed the answer. */
      readonly evaluatedAtMs: number;
    }) => {
      const { environment, project, summary, worktrees } = input;
      if (summary === null || environment === null) return null;
      return buildThreadSettlementModel(
        {
          projects: project === null ? [] : [project],
          worktrees,
          threads: [summary],
          environment,
          deliveryUnknownThreadKeys: environment.deliveryUnknown ? [reader.key] : undefined,
          autoSettleAfterDays: environment.autoSettleAfterDays,
        },
        0,
      );
    },
  );

  let evaluatedAtMs = 0;
  let nextEvaluationAtMs: number | null = null;
  /** At least once a minute, and at once when the last answer said it would change. */
  const settlementNow = (view: ThreadView) => {
    const now = Date.now();
    if (
      Math.floor(now / 60_000) !== Math.floor(evaluatedAtMs / 60_000) ||
      (nextEvaluationAtMs !== null && now >= nextEvaluationAtMs)
    ) {
      evaluatedAtMs = now;
    }
    const { environment, project, summary, worktrees } = view;
    const settlement = settlementOf({ environment, project, summary, worktrees, evaluatedAtMs });
    nextEvaluationAtMs = settlement?.nextSettlementEvaluationAtMs ?? null;
    return settlement;
  };

  const usageLimitOf = (view: ThreadView, canSnooze: boolean) => {
    const thread = view.chrome;
    if (!thread) return null;
    const nowMs = Date.now();
    const { config } = view;
    return deriveUsageLimitBanner({
      thread,
      nodeAutoResume: config?.settings.autoResumeLimitedThreads ?? null,
      recoverySupported: config?.environment.capabilities.usageLimitRecovery === true,
      snoozeEligibility: { canSnooze },
      snoozeSupported: config?.environment.capabilities.threadSnooze === true,
      dispatchAllowed:
        view.connected && view.mutationReady && !view.cached.actionsDisabled && !view.filesArriving,
      handoffTarget: deriveUsageLimitHandoffTarget({ thread, serverConfig: config, nowMs }),
      nowMs,
    });
  };

  const pendingOn = (banner: PendingBanner, subject: string): PendingBannerAction | null => {
    const pending = overlays.banners.get(bannerKey(reader.key, banner));
    return pending?.subject === subject ? pending : null;
  };

  function usageLimitBanner(limit: NonNullable<ReturnType<typeof usageLimitOf>>): WireBanner {
    const pending = pendingOn("usage-limit", limit.limit.limitId);
    const sending = pending?.sending ?? null;
    const { actions } = limit;
    const button = (id: BannerAction["id"], label: string, primary = false): BannerAction => ({
      id,
      label,
      primary,
      enabled: sending === null,
    });
    return {
      id: "usage-limit",
      kind: "usage-limit",
      tone: "warning",
      placement: "composer",
      title: limit.title,
      text: usageLimitBannerDescription(limit),
      hint: null,
      error: pending?.error ?? null,
      actions: [
        ...(actions.continueOnAccount
          ? [
              button(
                "handoff",
                sending === "handoff"
                  ? "Switching…"
                  : `Continue on ${actions.continueOnAccount.label}`,
                true,
              ),
            ]
          : []),
        ...(actions.resumeNow
          ? [
              button(
                "resume",
                sending === "resume" ? "Resuming…" : "Resume now",
                !actions.continueOnAccount,
              ),
            ]
          : []),
        ...(actions.autoResume
          ? [
              actions.autoResume.scheduled
                ? button("cancel-auto-resume", "Cancel auto-resume")
                : button("auto-resume", "Resume at reset"),
            ]
          : []),
        ...(actions.snoozeUntilReset ? [button("snooze", "Snooze until reset")] : []),
      ],
    };
  }

  function topBanners(view: ThreadView): ReadonlyArray<WireBanner> {
    const thread = view.detailLoaded ? view.chrome : undefined;
    const failed = visibleFailedTurnNotice(
      thread ? failedTurnNotice(thread) : null,
      overlays.dismissedTurns.get(reader.key) ?? null,
    );
    const error = threadErrorBannerMessage(view.chrome?.error ?? null, failed);
    const restarted = thread ? restartInterruptionNotice(thread) : null;
    const cached = view.cached.banner;
    const plain = { placement: "top", title: null, hint: null, error: null, actions: [] } as const;
    const pending =
      failed && thread && pendingOn("failed-turn", failedTurnSubject(thread, failed.turnId));
    return [
      ...(cached
        ? [
            {
              ...plain,
              id: "cached",
              kind: "cached" as const,
              tone: cached.tone,
              text: cached.text,
            },
          ]
        : []),
      ...(error === null
        ? []
        : [
            { ...plain, id: "error", kind: "error" as const, tone: "danger" as const, text: error },
          ]),
      ...(failed === null
        ? []
        : [
            {
              ...plain,
              id: "failed-turn",
              kind: "failed-turn" as const,
              tone: "danger" as const,
              title: failed.title,
              text: failed.detail ?? "",
              hint: "To try another model, pick it in the composer first.",
              error: pending?.error ?? null,
              actions: [
                {
                  id: "continue" as const,
                  label: "Continue",
                  primary: true,
                  enabled: view.canTakeTurn && (pending?.sending ?? null) === null,
                },
                { id: "dismiss" as const, label: "Dismiss", primary: false, enabled: true },
              ],
            },
          ]),
      ...(restarted === null
        ? []
        : [
            {
              ...plain,
              id: "restarted",
              kind: "restarted" as const,
              tone: "info" as const,
              text: restarted,
            },
          ]),
    ];
  }

  const temporaryOf = ({ summary, online, connected, refusal, cached }: ThreadView) =>
    summary &&
    temporaryBanner({
      summary,
      connected: connected && !cached.actionsDisabled,
      refusal,
      outdated: !online || cached.headerForcedOffline,
      pending: pendingOn("temporary", TEMPORARY_SUBJECT),
      nowMs: Date.now(),
    });

  return (view: ThreadView) => {
    const thread = view.chrome;
    const temporary = temporaryOf(view);
    const settlement = settlementNow(view);
    const entry = firstThreadSettlementEntry(settlement);
    const usageLimit = usageLimitOf(view, entry?.canSnooze === true);
    const activity = buildTimeline(thread)?.viewModel;
    const model = thread
      ? buildThreadHeaderModel({
          thread,
          project: view.project,
          worktree: view.worktree,
          pullRequestUrl: view.summary
            ? resolveThreadWorkspacePullRequestLink(view.summary, view.worktree)?.url
            : null,
          nodeLabel: view.environment?.label ?? null,
          hasPendingApproval: (activity?.pendingApprovals.length ?? 0) > 0,
          hasPendingUserInput: (activity?.pendingUserInputs.length ?? 0) > 0,
          forcedOffline: view.cached.headerForcedOffline,
          ...(entry ? { settlement: threadHeaderSettlement(entry) } : {}),
        })
      : null;
    const replies = forkable(view);
    const forkMessageId = thread?.messages.findLast(({ id }) => replies.has(id))?.id ?? null;
    const devices = useDeviceStateStore.getState().threadByKey[reader.key];
    const tools = threadWorkspaceTools({
      headerModel: model,
      capabilities: view.config?.environment.capabilities,
      hasProject: view.project !== null,
      hasCheckout: view.project !== null && !isChatProject(view.project),
      nodeBrowserAvailable: view.config?.nodeBrowser?.available === true,
      deviceAvailability: devices?.availability ?? null,
    });
    const sections =
      model === null || !thread
        ? []
        : buildThreadHeaderMenu({
            model,
            sourceControlAvailable: false,
            deviceAvailable: (devices?.attachedDeviceUdid ?? null) !== null,
            tools,
            sideChatAvailable: view.detailLoaded,
            forkAvailable: forkMessageId !== null,
            findAvailable: view.detailLoaded,
            addTaskAvailable: true,
            continueElsewhere: {
              title: CONTINUE_ELSEWHERE_COPY.menuLabel,
              blockedReason: continueElsewhereBlockedReason({
                project: view.project,
                sourceConfig: view.config,
                summary: view.summary,
              }),
            },
            copyProject:
              view.project !== null && !isChatProject(view.project)
                ? {
                    title: projectToolsText()("copy.menu"),
                  }
                : null,
            // The live thread, not its list row: the row's session lags a Stop.
            sessionStoppable:
              view.summary !== null &&
              listThreadLifecycleActions({ ...view.summary, session: thread.session }).some(
                ({ id }) => id === "stop-session",
              ),
            temporary: temporary !== null,
            busy:
              !view.connected ||
              view.cached.actionsDisabled ||
              overlays.busy.get(reader.key) !== undefined,
          });
    const menu =
      model === null
        ? []
        : sections.map(({ id, actions, more }): WireMenuSection => ({
            id,
            items: [
              ...menuItems(actions, model).map((item) =>
                item.id === "keep-temporary" ? keepItem(item, temporary?.banner) : item,
              ),
              ...(id === "chat" ? readAloudItems(view) : []),
            ],
            more: menuItems(more ?? [], model),
          }));
    const evaluations = [
      settlement?.nextSettlementEvaluationAtMs,
      usageLimit?.refreshAtMs,
      temporary?.nextChangeAtMs,
    ].filter((at): at is number => typeof at === "number");
    return {
      model,
      menu,
      forkMessageId,
      tools,
      usageLimit,
      title: displayedThreadTitle(model?.title, overlays.renames.get(reader.key) ?? null) ?? "",
      banners: [
        ...(temporary ? [temporary.banner] : []),
        ...topBanners(view),
        ...(usageLimit ? [usageLimitBanner(usageLimit)] : []),
      ],
      /** When time alone changes something here. */
      nextChangeAtMs: evaluations.length === 0 ? null : Math.min(...evaluations),
    };
  };
}

/** What Delete asks. This app always keeps a chat folder's files, and says where. */
function deleteConfirmationOf(view: ThreadView, reader: ThreadReader, title: string) {
  const folder =
    view.environmentState === undefined
      ? null
      : chatFolderForThreadDelete(view.environmentState, reader.environmentId, reader.threadId);
  const confirmation = threadDeleteConfirmation(title, null);
  return {
    title: confirmation.title,
    message:
      folder === null
        ? confirmation.message
        : `${confirmation.message} Its files stay in ${folder.folderPath}.`,
  };
}

export function headerTopic(
  services: ThreadServices,
  params: ThreadParams,
): TopicSource<HeaderTopic> {
  const reader = createThreadReader(services, params);
  const readHeader = createThreadHeader(services, reader);
  const readAgents = createThreadAgents(services, reader);
  let wakeAt: ((atMs: number | null) => void) | null = null;

  return {
    read: (): TopicValue<HeaderTopic> => {
      const view = reader.read();
      const { model, menu, forkMessageId, tools, title, banners, nextChangeAtMs } =
        readHeader(view);
      wakeAt?.(nextChangeAtMs);
      const machineLabel = view.environment?.label ?? "";
      const common = {
        machineLabel,
        cached: view.cached.headerForcedOffline,
        online: view.online && !view.cached.headerForcedOffline,
        taskId: reader.threadId,
      };
      return {
        state:
          model === null
            ? { ...EMPTY_HEADER, ...common, subtitle: machineLabel }
            : {
                ...common,
                title,
                subtitle: [model.nodeLabel, model.projectLabel].join(" · "),
                projectId: view.chrome?.projectId ?? null,
                projectLabel: model.projectLabel,
                worktreeLabel: model.worktreeLabel,
                branchLabel: model.branchLabel,
                statusLabel: model.statusLabel,
                statusTone: STATUS_TONES[model.statusLabel],
                accessibilityLabel: model.contextAccessibilityLabel,
                badge: model.changeRequest && {
                  label: model.changeRequest.label,
                  state: model.changeRequest.tone,
                  accessibilityLabel: model.changeRequest.accessibilityLabel,
                },
                filesAvailable: model.filesVisible,
                reviewAvailable: model.reviewVisible,
                sourceControl:
                  view.project && model.filesVisible
                    ? {
                        label: i18n.translator(i18n.getSnapshot(), mobileGitMessages)("git.title"),
                        projectId: view.project.id,
                        worktreeId: view.worktree?.id ?? null,
                      }
                    : null,
                scriptsAvailable: tools.scripts,
                notesAvailable: tools.notes,
                // Also one whose record is not here yet: its screens must not show the main checkout.
                worktreeId: view.worktree?.id ?? view.chrome?.worktreeId ?? null,
                terminalLabel: model.terminalVisible
                  ? i18n.translator(i18n.getSnapshot(), mobileTerminalMessages)("title")
                  : null,
                menu,
                agents: buildThreadAgentsEntry(readAgents(view)),
                goal: goalEntry(view, threadTexts.read()),
                watch: watchEntry(view, services.overlays.watches, threadTexts.read()),
                parent: parentOf(services, reader, view),
                forkMessageId,
                copyReference: model.copyReference.value,
                deleteConfirmation: deleteConfirmationOf(view, reader, title),
              },
        lists: { banners },
      };
    },
    subscribe: (onChange) => {
      const release = reader.retain(false);
      let timer: ReturnType<typeof setTimeout> | null = null;
      const disarm = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
      };
      wakeAt = (atMs) => {
        disarm();
        if (atMs === null) return;
        const delay = Math.min(MAX_TIMER_DELAY_MS, Math.max(1, atMs - Date.now() + 1));
        timer = setTimeout(onChange, delay);
      };
      const { banners, busy, dismissedTurns, renames, watches } = services.overlays;
      const stop = subscribeAll(
        [
          reader.subscribe,
          (listener) => useAgentControlStore.subscribe(listener),
          i18n.subscribe,
          (changed) => useDeviceStateStore.subscribe(changed),
          services.core.settings.sharingMode.subscribe,
          ...[banners, busy, dismissedTurns, renames, watches].map(({ subscribe }) => subscribe),
        ],
        onChange,
      );
      return () => {
        stop();
        disarm();
        wakeAt = null;
        release();
      };
    },
  };
}
