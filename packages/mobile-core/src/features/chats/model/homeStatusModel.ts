import { providerUsageExhaustion } from "@ryco/shared/providerUsageLimit";
import { providerInstanceDisplayName } from "@ryco/client-runtime/state/composer";
import { listDirectProviderAccounts, rateLimitsObservedAt } from "@ryco/client-runtime/usage";
import type { EnvironmentId, EnvironmentMachineKind, ServerProvider } from "@ryco/contracts";

import { agoLabel, epochOf, MINUTE, resetLabel, type HomeTexts } from "./homeWords.ts";
import type { InboxEnvironment } from "./inboxModel.ts";
import { machineTone } from "./machinePickerModel.ts";
import type { WorkspaceConnectionState } from "./workspaceConnectionStatus.ts";

// The machine control at the top left, its picker, and the one slim line over the list.

export type MachineState = "online" | "reconnecting" | "offline";

export interface HomeMachine {
  readonly id: EnvironmentId;
  readonly label: string;
  readonly kind: EnvironmentMachineKind;
  readonly state: MachineState;
  /** It connects for the first time: there is nothing of it to lose. */
  readonly isNew: boolean;
  readonly viewOnly: boolean;
}

/** A machine on its way, back or for the first time, is reconnecting; saved rows mean away. */
export function machineStateOf(
  environment: InboxEnvironment,
  reconnecting: ReadonlySet<EnvironmentId>,
): MachineState {
  const tone = machineTone(environment);
  if (tone === "connected") return "online";
  return tone === "connecting" || reconnecting.has(environment.environmentId)
    ? "reconnecting"
    : "offline";
}

const STATE_LABEL = {
  online: "machine.online",
  reconnecting: "machine.reconnecting",
  offline: "machine.offline",
} as const satisfies Record<MachineState, string>;

const stateLabel = ({ state, isNew }: HomeMachine, t: HomeTexts) =>
  t(isNew && state === "reconnecting" ? "machine.connecting" : STATE_LABEL[state]);

/** As the design names them. */
const kindLabel = (kind: EnvironmentMachineKind, t: HomeTexts) =>
  t(kind === "mini-pc" ? "kind.desktop" : `kind.${kind}`);

export function homeMachineControl(
  machines: ReadonlyArray<HomeMachine>,
  selected: EnvironmentId | null,
  t: HomeTexts,
) {
  const one = machines.length === 1 ? machines[0] : machines.find(({ id }) => id === selected);
  const about = one ? [one] : machines;
  if (about.length === 0) return null;
  const online = about.filter(({ state }) => state === "online").length;
  const title = one ? one.label : t("machine.count", { count: machines.length });
  const detail = one
    ? stateLabel(one, t)
    : online === machines.length
      ? t("machine.allOnline")
      : online === 0 && about.some(({ state }) => state === "reconnecting")
        ? t("machine.reconnecting")
        : t("machine.someOnline", { online, total: machines.length });
  return {
    title,
    detail,
    kind: one?.kind ?? null,
    warns: online < about.length,
    accessibilityLabel: t("machine.choose", { machines: title, state: detail }),
  };
}

export function homeMachinePicker(machines: ReadonlyArray<HomeMachine>, t: HomeTexts) {
  const online = machines.filter(({ state }) => state === "online").length;
  return {
    all:
      machines.length > 1
        ? {
            label: t("machine.all"),
            detail: t("machine.someOnline", { online, total: machines.length }),
          }
        : null,
    machines: machines.map((machine) => {
      const kind = kindLabel(machine.kind, t);
      return {
        id: machine.id as string,
        label: machine.label,
        kind: machine.kind,
        kindLabel: machine.viewOnly ? t("machine.viewOnly", { kind }) : kind,
        state: machine.state,
        stateLabel: stateLabel(machine, t),
      };
    }),
    retryLabel: online < machines.length ? t("words.tryAgain") : null,
    manageLabel: t("machine.manage"),
  };
}

export interface HomeLine {
  readonly icon: "disconnected" | "limit" | null;
  readonly strong: string;
  readonly text: string;
  readonly action: "retry" | "open-usage" | null;
  readonly actionLabel: string | null;
}

const retry = (t: HomeTexts) => ({ action: "retry", actionLabel: t("words.tryAgain") }) as const;
const say = (text: string): HomeLine => ({
  icon: null,
  strong: "",
  text,
  action: null,
  actionLabel: null,
});

/** "MacBook Pro offline", "Studio, Windows laptop offline · 1 reconnecting". */
function lostMachinesLine(lost: ReadonlyArray<HomeMachine>, t: HomeTexts): HomeLine | null {
  const named = (state: MachineState) =>
    lost.filter((machine) => machine.state === state).map(({ label }) => label);
  const offline = named("offline");
  const reconnecting = named("reconnecting");
  const names = offline.length > 0 ? offline : reconnecting;
  if (names.length === 0) return null;
  const strong =
    names.length > 2
      ? t("line.namesAndMore", { name: names[0]!, count: names.length - 1 })
      : names.join(", ");
  const text =
    offline.length === 0
      ? t("line.reconnecting", { count: reconnecting.length })
      : reconnecting.length === 0
        ? t("line.offline")
        : t("line.offlineAndReconnecting", { count: reconnecting.length });
  return { icon: "disconnected", strong, text, ...retry(t) };
}

/** A reached limit is news for as long as nothing says when it ends. */
const LIMIT_AGE_MS = 24 * 3_600_000;

/** What a machine last reported of its providers. */
export interface ReportedProviders {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly providers: ReadonlyArray<ServerProvider>;
}

/** The limits the machines last reported as reached. Nothing is read for this. */
function limitLine(
  reported: ReadonlyArray<ReportedProviders>,
  nowMs: number,
  t: HomeTexts,
): HomeLine | null {
  // One account that several machines use counts once, by its latest read.
  const { accounts } = listDirectProviderAccounts(
    reported.map((machine) => ({ ...machine, hubs: [] })),
  );
  const reached = accounts.flatMap(({ snapshot }) => {
    const { exhausted, resetAt } = providerUsageExhaustion(snapshot, nowMs);
    const readAt = epochOf(rateLimitsObservedAt(snapshot));
    if (!exhausted || readAt === null) return [];
    if (resetAt === null && nowMs - readAt > LIMIT_AGE_MS) return [];
    return [{ name: providerInstanceDisplayName(snapshot), resetAt: epochOf(resetAt), readAt }];
  });
  const [first] = reached;
  if (first === undefined) return null;
  const readAt = Math.min(...reached.map((limit) => limit.readAt));
  const read =
    nowMs - readAt < MINUTE
      ? t("line.readNow")
      : t("line.read", { time: agoLabel(readAt, nowMs, t, true) });
  const base = { icon: "limit", action: "open-usage", actionLabel: null } as const;
  if (reached.length > 1) {
    const names = [...new Set(reached.map((limit) => limit.name))];
    const strong =
      names.length > 2
        ? t("line.limitsMany", { count: reached.length })
        : t("line.limits", {
            agents:
              names.length === 2
                ? t("line.and", { first: names[0]!, second: names[1]! })
                : names[0]!,
          });
    return { ...base, strong, text: `· ${read}` };
  }
  const resets =
    first.resetAt === null
      ? ""
      : `· ${t("line.resets", { time: resetLabel(first.resetAt, nowMs, t) })} `;
  return { ...base, strong: t("line.limit", { agent: first.name }), text: `${resets}· ${read}` };
}

/** What `WorkspaceRecovery` says of machines that nothing brings back, by its own words. */
const STOPPED = {
  "Could not reach your Hub.": "line.hubUnreachable",
  "Could not connect to your machines.": "line.machinesUnreachable",
} as const;

export function stoppedText(stopped: string, t: HomeTexts): string {
  return Object.hasOwn(STOPPED, stopped) ? t(STOPPED[stopped as keyof typeof STOPPED]) : stopped;
}

/** What the line says while no machine is reached and none is known to be down. */
export function connectionText(state: WorkspaceConnectionState, t: HomeTexts): string {
  switch (state.kind) {
    case "offline":
      return t("line.phoneOffline");
    case "error":
      return state.message;
    case "saved":
      return t("line.savedView");
    case "connecting":
    case "loading":
      return t("line.loadingChats");
    case "syncing":
      return t("line.updatingChats");
    case "none":
      return t("line.notConnected");
  }
}

/** One thing at a time: what keeps the list from being true first, then what stops the work. */
export function homeLine(input: {
  readonly machines: ReadonlyArray<HomeMachine>;
  /** The machines whose loss is not just a blink. */
  readonly lost: ReadonlySet<EnvironmentId>;
  readonly checking: boolean;
  readonly phoneOffline: boolean;
  /** Why nothing brings the machines back until the person does something. */
  readonly stopped: string | null;
  /** The list is still on its way, or a machine says what is wrong. */
  readonly notice: { readonly label: string; readonly canRetry: boolean } | null;
  /** What the machines in view last reported. */
  readonly reported: ReadonlyArray<ReportedProviders>;
  readonly nowMs: number;
  readonly t: HomeTexts;
}): HomeLine | null {
  const { machines, t } = input;
  if (input.checking) return say(t("line.checking", { count: machines.length }));
  if (input.phoneOffline) return { ...say(t("line.phoneOffline")), icon: "disconnected" };
  if (input.stopped !== null) {
    return { ...say(stoppedText(input.stopped, t)), icon: "disconnected", ...retry(t) };
  }
  const lost = lostMachinesLine(
    machines.filter(({ id }) => input.lost.has(id)),
    t,
  );
  if (lost !== null) return lost;
  if (input.notice !== null) {
    return { ...say(input.notice.label), ...(input.notice.canRetry ? retry(t) : {}) };
  }
  return limitLine(input.reported, input.nowMs, t);
}
