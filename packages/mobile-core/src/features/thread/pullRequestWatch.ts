import {
  isArchivedThreadStub,
  pullRequestWatchControlKey,
  pullRequestWatchControlState,
  pullRequestWatchErrorMessage,
  pullRequestWatchInput,
  pullRequestWatchSwitchRequest,
  type PullRequestWatchAction,
  type PullRequestWatchControlState,
  type PullRequestWatchCopy,
  type PullRequestWatchSwitchRequest,
  type PullRequestWatchTarget,
  type PullRequestWatchTone,
} from "@ryco/client-runtime/state/threads";

import { CommandFailure, type TopicSource } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import type { threadContract, ThreadParams } from "./contract.ts";
import {
  buildPullRequestWatch,
  type ThreadHeaderPullRequestWatch,
} from "./model/threadHeaderModel.ts";
import type { Overlay } from "./overlay.ts";
import { createThreadReader, type ThreadReader, type ThreadView } from "./reader.ts";
import type { ThreadServices } from "./services.ts";
import { threadTexts, type ThreadTexts } from "./texts.ts";

type WatchTopic = (typeof threadContract)["topics"]["pullRequestWatch"];
type WatchState = WatchTopic["state"]["Type"];

/** A change on its way, or what went wrong with the last one. */
export interface WatchChange {
  readonly sending: boolean;
  /** Where the switch was put, until the chat's own state answers it. */
  readonly request: PullRequestWatchSwitchRequest | null;
  readonly error: string | null;
}

interface Control {
  readonly key: string;
  readonly target: PullRequestWatchTarget;
  readonly watches: ThreadHeaderPullRequestWatch["watches"];
  readonly otherWorkspace: boolean;
  readonly state: PullRequestWatchControlState;
  readonly change: WatchChange | undefined;
}

const TONES = {
  muted: "muted",
  active: "working",
  warning: "attention",
} as const satisfies Record<PullRequestWatchTone, string>;

const copyOf = derived(({ t }: { readonly t: ThreadTexts }): PullRequestWatchCopy => ({
  watching: t("watch.watching"),
  watchingShort: t("watch.watchingShort"),
  alsoNews: t("watch.alsoNews"),
  fixing: (attempt, max) => t("watch.fixing", { attempt, max }),
  fixingShort: (attempt, max) => t("watch.fixingShort", { attempt, max }),
  fixStarting: t("watch.fixStarting"),
  fixAwaited: t("watch.fixAwaited"),
  paused: (reason, max) => {
    if (reason === "no-push") return t("watch.pausedNoPush");
    if (reason === "start-failed") return t("watch.pausedNoStart");
    return max === 1 ? t("watch.pausedOne") : t("watch.pausedMany", { max });
  },
  pausedShort: t("watch.pausedShort"),
  autoFix: t("watch.checks"),
  autoFixShort: t("watch.autoFixShort"),
  autoFixDetail: (max) => (max === 1 ? t("watch.autoFixOne") : t("watch.autoFixMany", { max })),
  ended: (reason) => t(`watch.ended.${reason}`),
}));

/** The chat's watch by the rules every client shares; null when there is nothing to show of it. */
function controlOf(
  { chrome, summary, config, worktree, cached, environment }: ThreadView,
  changes: Overlay<WatchChange>,
  t: ThreadTexts,
): Control | null {
  if (!chrome || environment === null) return null;
  const watch = buildPullRequestWatch({
    available: config?.pullRequestWatch?.available === true,
    watches:
      summary && !isArchivedThreadStub(summary) ? (summary.pullRequestWatches ?? null) : null,
    worktree,
    threadWorktreeId: chrome.worktreeId ?? null,
    threadActive: chrome.archivedAt === null && chrome.settledOverride !== "settled",
    stale: cached.headerForcedOffline,
  });
  if (watch === null) return null;
  const { target, startable, watches, otherWorkspace } = watch;
  const key = pullRequestWatchControlKey({
    environmentId: environment.environmentId,
    threadId: chrome.id,
    number: target.number,
  });
  const change = changes.get(key);
  const state = pullRequestWatchControlState({
    watches,
    target,
    startable,
    autoFixHere: !otherWorkspace,
    key,
    request: change?.request ?? null,
    copy: copyOf({ t }),
  });
  if (state.requestDone && change?.sending === false) {
    // Answered: kept, it would answer again once the chat's watches look as they did before it.
    queueMicrotask(() => {
      if (changes.get(key) === change) changes.set(key, undefined);
    });
  }
  return state.view === null && !state.switchOffered && state.endedLabel === null
    ? null
    : { key, target, watches, otherWorkspace, state, change };
}

/** The watch's place in the chat: what goes on, or that Auto-fix CI can be turned on. */
export function watchEntry(view: ThreadView, changes: Overlay<WatchChange>, t: ThreadTexts) {
  const control = controlOf(view, changes, t);
  if (control === null) return null;
  const { number } = control.target;
  const { view: active, endedLabel } = control.state;
  const stale = view.cached.headerForcedOffline;
  const state = active?.shortLabel ?? t("watch.autoFix");
  return {
    // The badge above names the workspace's pull request: a watch of another one says which.
    label: view.worktree?.prNumber === number ? state : t("watch.other", { number, state }),
    tone: active && !stale ? TONES[active.tone] : ("muted" as const),
    prominent: active !== null && active.tone !== "muted" && !stale,
    accessibilityLabel: t("watch.open", {
      number,
      state: active?.label ?? endedLabel ?? t("watch.autoFix"),
    }),
  };
}

const actionsOf = ({ state }: Control): ReadonlyArray<PullRequestWatchAction> => [
  ...(state.switchOffered
    ? [state.autoFixChecked ? ("auto-fix-off" as const) : ("auto-fix-on" as const)]
    : []),
  ...(state.view?.paused ? (["resume"] as const) : []),
  ...(state.view ? (["stop"] as const) : []),
];

function wireWatch(control: Control, view: ThreadView, t: ThreadTexts): WatchState["watch"] {
  const { target, state, change, otherWorkspace } = control;
  const { view: active } = state;
  const ready = view.maySetPullRequestWatch;
  return {
    title: t("watch.title", { number: target.number }),
    autoFix: state.switchOffered ? { label: t("watch.autoFix"), isOn: state.autoFixChecked } : null,
    status: active?.label ?? state.endedLabel ?? t("watch.offer"),
    tone: TONES[active?.tone ?? "muted"],
    detail: active?.detail ?? null,
    actions: actionsOf(control).flatMap((id) =>
      id === "resume" || id === "stop"
        ? [{ id, label: t(`watch.${id}`), detail: t(`watch.${id}Detail`) }]
        : [],
    ),
    enabled: ready && change?.sending !== true,
    note:
      !ready && (state.switchOffered || active !== null)
        ? view.online
          ? t("watch.refused")
          : t("watch.offline")
        : otherWorkspace && !state.switchOffered
          ? t("watch.elsewhere")
          : null,
    error: change?.error ?? null,
  };
}

export function pullRequestWatchTopic(
  services: ThreadServices,
  params: ThreadParams,
): TopicSource<WatchTopic> {
  const reader = createThreadReader(services, params);
  const { watches } = services.overlays;
  return {
    read: () => {
      const view = reader.read();
      const t = threadTexts.read();
      const control = controlOf(view, watches, t);
      return { state: { watch: control && wireWatch(control, view, t) }, lists: {} };
    },
    subscribe: (onChange) => {
      const release = reader.retain(false);
      const stop = subscribeAll(
        [reader.subscribe, watches.subscribe, threadTexts.subscribe],
        onChange,
      );
      return () => {
        stop();
        release();
      };
    },
  };
}

/** Sends one change. The switch moves at once; the chat's own state answers it later. */
export async function changePullRequestWatch(
  services: Pick<ThreadServices, "overlays" | "requireApi">,
  reader: ThreadReader,
  view: ThreadView,
  action: PullRequestWatchAction,
): Promise<void> {
  const t = threadTexts.read();
  const { watches } = services.overlays;
  const refuse = (message: string) => new CommandFailure("not-ready", message);
  if (!view.maySetPullRequestWatch) {
    throw refuse(view.online ? t("watch.refused") : t("watch.offline"));
  }
  const control = controlOf(view, watches, t);
  if (control === null || !actionsOf(control).includes(action)) throw refuse(t("watch.changed"));
  if (control.change?.sending) return;
  const { key, target } = control;
  const request = pullRequestWatchSwitchRequest(action, key, control.watches);
  watches.set(key, { sending: true, request, error: null });
  try {
    const send = services.requireApi(reader.environmentId).sourceControl.setPullRequestWatch;
    if (send === undefined) throw new Error(t("watch.offline"));
    await send(pullRequestWatchInput({ threadId: reader.threadId, ...target }, action));
    watches.set(
      key,
      request === null
        ? undefined
        : { sending: false, request: { ...request, settled: true }, error: null },
    );
  } catch (error) {
    const failed = t(action === "stop" ? "watch.stopFailed" : "watch.changeFailed", {
      number: target.number,
    });
    const reason = pullRequestWatchErrorMessage(error);
    watches.set(key, {
      sending: false,
      request: null,
      error: reason === null ? failed : `${failed} ${reason}`,
    });
  }
}
