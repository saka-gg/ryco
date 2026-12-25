import { ENVIRONMENT_MACHINE_LABELS } from "@ryco/shared/environmentIcon";
import { providerUsageExhaustion } from "@ryco/shared/providerUsageLimit";
import { providerInstanceDisplayName } from "@ryco/client-runtime/state/composer";
import { listDirectProviderAccounts, rateLimitsObservedAt } from "@ryco/client-runtime/usage";
import type { EnvironmentId, EnvironmentMachineKind, ServerProvider } from "@ryco/contracts";

import { agoLabel, epochOf, resetLabel } from "./homeWords.ts";
import type { InboxEnvironment } from "./inboxModel.ts";
import { machineTone } from "./machinePickerModel.ts";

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

const STATE_LABEL: Readonly<Record<MachineState, string>> = {
  online: "Online",
  reconnecting: "Reconnecting",
  offline: "Offline",
};

const stateLabel = ({ state, isNew }: HomeMachine) =>
  isNew && state === "reconnecting" ? "Connecting" : STATE_LABEL[state];

/** As the design names them; the rest as everywhere. */
const KIND_LABEL: Readonly<Record<EnvironmentMachineKind, string>> = {
  ...ENVIRONMENT_MACHINE_LABELS,
  "mini-pc": "Desktop",
  windows: "Windows PC",
};

export function homeMachineControl(
  machines: ReadonlyArray<HomeMachine>,
  selected: EnvironmentId | null,
) {
  const one = machines.length === 1 ? machines[0] : machines.find(({ id }) => id === selected);
  const about = one ? [one] : machines;
  if (about.length === 0) return null;
  const online = about.filter(({ state }) => state === "online").length;
  const title = one ? one.label : `${machines.length} machines`;
  const detail = one
    ? stateLabel(one)
    : online === machines.length
      ? "All online"
      : online === 0 && about.some(({ state }) => state === "reconnecting")
        ? "Reconnecting"
        : `${online} of ${machines.length} online`;
  return {
    title,
    detail,
    kind: one?.kind ?? null,
    warns: online < about.length,
    accessibilityLabel: `${title}, ${detail}. Choose a machine`,
  };
}

export function homeMachinePicker(machines: ReadonlyArray<HomeMachine>) {
  const online = machines.filter(({ state }) => state === "online").length;
  return {
    all:
      machines.length > 1
        ? { label: "All machines", detail: `${online} of ${machines.length} online` }
        : null,
    machines: machines.map((machine) => ({
      id: machine.id as string,
      label: machine.label,
      kind: machine.kind,
      kindLabel: `${KIND_LABEL[machine.kind]}${machine.viewOnly ? " · view only" : ""}`,
      state: machine.state,
      stateLabel: stateLabel(machine),
    })),
    retryLabel: online < machines.length ? "Try again" : null,
    manageLabel: "Manage machines",
  };
}

export interface HomeLine {
  readonly icon: "disconnected" | "limit" | null;
  readonly strong: string;
  readonly text: string;
  readonly action: "retry" | "open-usage" | null;
  readonly actionLabel: string | null;
}

const RETRY = { action: "retry", actionLabel: "Try again" } as const;
const say = (text: string): HomeLine => ({
  icon: null,
  strong: "",
  text,
  action: null,
  actionLabel: null,
});

/** "MacBook Pro offline", "Studio, Windows laptop offline · 1 reconnecting". */
function lostMachinesLine(lost: ReadonlyArray<HomeMachine>): HomeLine | null {
  const named = (state: MachineState) =>
    lost.filter((machine) => machine.state === state).map(({ label }) => label);
  const offline = named("offline");
  const reconnecting = named("reconnecting");
  const names = offline.length > 0 ? offline : reconnecting;
  if (names.length === 0) return null;
  const strong = names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(", ");
  const text =
    offline.length === 0
      ? "reconnecting"
      : reconnecting.length === 0
        ? "offline"
        : `offline · ${reconnecting.length} reconnecting`;
  return { icon: "disconnected", strong, text, ...RETRY };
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

/** "read 4 min ago", "read Wed". */
const readLabel = (readAt: number, nowMs: number) =>
  `read ${agoLabel(readAt, nowMs).replace(/^(Just|Yesterday)/u, (word) => word.toLowerCase())}`;

/** The limits the machines last reported as reached. Nothing is read for this. */
function limitLine(reported: ReadonlyArray<ReportedProviders>, nowMs: number): HomeLine | null {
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
  const read = readLabel(Math.min(...reached.map((limit) => limit.readAt)), nowMs);
  const base = { icon: "limit", action: "open-usage", actionLabel: null } as const;
  if (reached.length > 1) {
    const names = [...new Set(reached.map((limit) => limit.name))];
    const strong =
      names.length > 2
        ? `${reached.length} usage limits reached`
        : `${names.join(" and ")} limits reached`;
    return { ...base, strong, text: `· ${read}` };
  }
  const resets = first.resetAt === null ? "" : `· resets ${resetLabel(first.resetAt, nowMs)} `;
  return { ...base, strong: `${first.name} limit reached`, text: `${resets}· ${read}` };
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
}): HomeLine | null {
  const { machines } = input;
  if (input.checking) {
    return say(`Checking ${machines.length === 1 ? "1 machine" : `${machines.length} machines`}`);
  }
  if (input.phoneOffline) return { ...say("You are offline"), icon: "disconnected" };
  if (input.stopped !== null) return { ...say(input.stopped), icon: "disconnected", ...RETRY };
  const lost = lostMachinesLine(machines.filter(({ id }) => input.lost.has(id)));
  if (lost !== null) return lost;
  if (input.notice !== null) {
    return { ...say(input.notice.label), ...(input.notice.canRetry ? RETRY : {}) };
  }
  return limitLine(input.reported, input.nowMs);
}
