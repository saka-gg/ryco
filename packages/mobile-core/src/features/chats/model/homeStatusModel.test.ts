import type { EnvironmentId, ServerProvider } from "@ryco/contracts";
import { ProviderDriverKind, ProviderInstanceId } from "@ryco/contracts/provider-instance";
import { describe, expect, it } from "vite-plus/test";

import { t } from "./homeChatFixture.ts";
import {
  connectionText,
  homeLine,
  homeMachineControl,
  homeMachinePicker,
  type HomeMachine,
  type ReportedProviders,
} from "./homeStatusModel.ts";

const NOW = new Date(2026, 9, 15, 14, 0).getTime();
const id = (value: string) => value as EnvironmentId;
const machine = (label: string, fields: Partial<HomeMachine> = {}): HomeMachine => ({
  id: id(label),
  label,
  kind: "laptop",
  state: "online",
  isNew: false,
  viewOnly: false,
  ...fields,
});
const SEVEN = [
  machine("MacBook M5"),
  machine("MacBook Pro M4"),
  machine("Desktop", { kind: "windows" }),
  machine("Mac mini", { kind: "mini-pc" }),
  machine("build-server", { kind: "server", state: "reconnecting" }),
  machine("Studio", { state: "offline" }),
  machine("Windows laptop", { state: "offline" }),
];

describe("the machine control", () => {
  it("says how many are reached, or the one", () => {
    expect(homeMachineControl(SEVEN.slice(0, 3), null, t)).toMatchObject({
      title: "3 machines",
      detail: "All online",
      kind: null,
      warns: false,
    });
    expect(homeMachineControl(SEVEN, null, t)).toMatchObject({
      title: "7 machines",
      detail: "4 of 7 online",
      warns: true,
    });
    expect(homeMachineControl(SEVEN, id("Studio"), t)).toMatchObject({
      title: "Studio",
      detail: "Offline",
      kind: "laptop",
      warns: true,
    });
    expect(homeMachineControl([machine("Studio")], null, t)).toMatchObject({
      title: "Studio",
      detail: "Online",
    });
    expect(homeMachineControl([], null, t)).toBeNull();
  });

  it("says that they come back while none is reached", () => {
    const back = [machine("a", { state: "reconnecting" }), machine("b", { state: "offline" })];
    expect(homeMachineControl(back, null, t)!.detail).toBe("Reconnecting");
    expect(
      homeMachineControl([machine("a", { state: "reconnecting", isNew: true })], null, t)!.detail,
    ).toBe("Connecting");
  });

  it("lists seven machines with what each is", () => {
    const picker = homeMachinePicker(SEVEN, t);
    expect(picker.all).toEqual({ label: "All machines", detail: "4 of 7 online" });
    expect(picker.machines).toHaveLength(7);
    expect(picker.machines[4]).toMatchObject({
      kindLabel: "Server",
      state: "reconnecting",
      stateLabel: "Reconnecting",
    });
    expect(picker.retryLabel).toBe("Try again");
    expect(homeMachinePicker([machine("a", { viewOnly: true })], t)).toMatchObject({
      all: null,
      machines: [{ kindLabel: "Laptop · view only" }],
      retryLabel: null,
    });
  });
});

describe("the slim line", () => {
  const codex = (label: string, fields: Partial<ServerProvider> = {}): ReportedProviders => ({
    environmentId: id(label),
    label,
    connected: true,
    providers: [
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        models: [],
        slashCommands: [],
        skills: [],
        auth: { status: "authenticated", email: "a@example.com" },
        checkedAt: new Date(NOW - 4 * 60_000).toISOString(),
        rateLimits: {
          primary: {
            usedPercent: 100,
            windowDurationMins: 300,
            resetsAt: Math.floor(new Date(2026, 9, 15, 18, 0).getTime() / 1000),
          },
        },
        ...fields,
      },
    ],
  });
  const line = (input: Partial<Parameters<typeof homeLine>[0]> = {}) => {
    const { machines = SEVEN.slice(0, 3) } = input;
    return homeLine({
      machines,
      lost: new Set(machines.filter(({ state }) => state !== "online").map((of) => of.id)),
      checking: false,
      phoneOffline: false,
      stopped: null,
      notice: null,
      reported: [],
      nowMs: NOW,
      t,
      ...input,
    });
  };

  it("is not there while all is well", () => {
    expect(line()).toBeNull();
  });

  it("says one thing at a time: a lost machine before a reached limit", () => {
    const reported = [codex("MacBook M5")];
    expect(line({ machines: SEVEN, reported })).toEqual({
      icon: "disconnected",
      strong: "Studio, Windows laptop",
      text: "offline · 1 reconnecting",
      action: "retry",
      actionLabel: "Try again",
    });
    expect(line({ machines: SEVEN, reported, checking: true })).toMatchObject({
      text: "Checking 7 machines",
      action: null,
    });
    expect(line({ reported })).toMatchObject({ icon: "limit", action: "open-usage" });
  });

  it("keeps a machine out of it that is only gone for a blink", () => {
    expect(line({ machines: SEVEN, lost: new Set() })).toBeNull();
  });

  it("says a limit once for an account that several machines use, and how old it is", () => {
    const { strong, text } = line({ reported: [codex("MacBook M5"), codex("Desktop")] })!;
    expect(strong).toBe("Codex limit reached");
    expect(text).toMatch(/^· resets (18:00|6:00 PM) · read 4 min ago$/u);
  });

  it("forgets a limit nobody read for a day and that says no end", () => {
    const old = {
      checkedAt: new Date(NOW - 30 * 3_600_000).toISOString(),
      rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300 } },
    };
    expect(line({ reported: [codex("MacBook M5", old)] })).toBeNull();
  });

  it("speaks of chats while the first list is on its way, and lets a machine's error speak", () => {
    expect(connectionText({ kind: "loading" }, t)).toBe("Loading chats…");
    expect(connectionText({ kind: "connecting" }, t)).toBe("Loading chats…");
    expect(connectionText({ kind: "error", message: "Port closed" }, t)).toBe("Port closed");
    expect(line({ stopped: "Could not reach your Hub." })).toMatchObject({
      text: "Could not reach your Hub.",
      action: "retry",
    });
  });
});
