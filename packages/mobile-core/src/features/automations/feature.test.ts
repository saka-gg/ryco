import { useAgentControlStore } from "@ryco/client-runtime/state/agentControl";
import { ProviderInstanceId, type ServerProvider } from "@ryco/contracts";
import { ProviderDriverKind } from "@ryco/contracts/provider-instance";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  LAPTOP,
  minutesAgo,
  NOW,
  project,
  startMachinesHost,
  STUDIO,
  thread,
} from "../../../test/support/chatsHost.ts";
import { automationsContract } from "./contract.ts";
import { steppedInterval } from "./editor.ts";
import { automationsFeature } from "./feature.ts";

const DAY = 24 * 60 * 60_000;
const inMinutes = (minutes: number) => minutesAgo(-minutes);

const provider: Partial<ServerProvider> = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  displayName: "Codex",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: minutesAgo(1),
  models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
};

const definition = (enabled = true) => ({
  execution: {
    projectId: "ryco",
    title: "Morning review",
    prompt: "Review what changed.",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "approval-required",
    envMode: "worktree",
  },
  schedule: {
    kind: "fixed-interval",
    startsAt: inMinutes(60),
    intervalMs: 2 * 60 * 60_000,
    endsAt: new Date(NOW + 20 * DAY).toISOString(),
  },
  enabled,
});

const run = (id: string, status: string, fields: Record<string, unknown> = {}) => ({
  run: {
    runId: id,
    automationId: "morning",
    automationRevision: 3,
    projectId: "ryco",
    scheduledFor: minutesAgo(5),
    coalescedOccurrences: 0,
    status,
    proposalId: `proposal-${id}`,
    createdAt: minutesAgo(5),
    updatedAt: minutesAgo(5),
  },
  execution: null,
  threadIds: [],
  unread: false,
  retryOfRunId: null,
  ...fields,
});

const automation = (fields: Record<string, unknown> = {}) => ({
  automationId: "morning",
  projectId: "ryco",
  definition: definition(),
  revision: 3,
  enabled: true,
  cancelled: false,
  cancelledAt: null,
  nextRunAt: inMinutes(60) as string | null,
  createdAt: minutesAgo(600),
  updatedAt: minutesAgo(600),
  ...fields,
});

async function start() {
  const machine = {
    automations: [automation()] as unknown[],
    runs: [] as unknown[],
    proposals: [] as unknown[],
    snapshot: vi.fn(async (): Promise<unknown> => ({
      automations: machine.automations,
      runs: machine.runs,
      proposals: machine.proposals,
      unavailableRecords: 0,
      historyLimit: 50,
    })),
    command: vi.fn(async (_command: Record<string, unknown>): Promise<unknown> => ({})),
    acceptProposal: vi.fn(async () => ({})),
    rejectProposal: vi.fn(async () => ({})),
  };
  const host = await startMachinesHost(automationsContract, automationsFeature, {
    api: {
      automationCentre: { snapshot: machine.snapshot, command: machine.command },
      agentControl: {
        acceptProposal: machine.acceptProposal,
        rejectProposal: machine.rejectProposal,
        subscribeProposals: () => () => undefined,
      },
    },
  });
  const add = (
    id: typeof STUDIO,
    label: string,
    role: "owner" | "client" = "owner",
    isOn = true,
  ) => {
    host.addMachine(id, label, role, (config) => ({
      ...config,
      providers: [provider as ServerProvider],
      settings: {
        ...config.settings,
        agentControl: { ...config.settings.agentControl, enabled: isOn },
      },
    }));
    host.sync([thread("t1", { title: "Fix CI" })], {
      environmentId: id,
      projects: [project("ryco", "ryco")],
    });
  };
  return { host, machine, add };
}

let current: Awaited<ReturnType<typeof start>>;
const everywhere = { environmentId: null, projectId: null };
const morning = { environmentId: STUDIO, projectId: "ryco", automationId: "morning" };
const settle = () => vi.advanceTimersByTimeAsync(50);

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW });
  current = await start();
});

afterEach(() => {
  current.host.dispose();
  useAgentControlStore.setState(useAgentControlStore.getInitialState(), true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the list", () => {
  it("says what each one does, when next, whether it is on and how the last run went", async () => {
    const { host, machine, add } = current;
    machine.runs = [run("r1", "completed", { threadIds: ["t1"] })];
    add(STUDIO, "Studio");
    const list = host.open("list", everywhere);
    await settle();
    expect(list.read().state.empty).toBeNull();
    expect(list.read().lists.rows).toMatchObject([
      {
        heading: "ryco",
        title: "Morning review",
        cadence: "Every 2 hours",
        next: expect.stringMatching(/^Next: .*in 1h$/),
        last: expect.stringMatching(/^Last run 5m ago: /),
        hasSwitch: true,
        isOn: true,
        canSwitch: true,
      },
    ]);
  });

  it("offers the first one where there is none, on a machine that takes it", async () => {
    const { host, machine, add } = current;
    machine.snapshot.mockResolvedValue({
      automations: [],
      runs: [],
      proposals: [],
      unavailableRecords: 0,
      historyLimit: 50,
    });
    add(STUDIO, "Studio");
    const list = host.open("list", everywhere);
    await settle();
    expect(list.read().state.empty?.action).toBe("new");
    expect(list.read().state.newIn).toEqual({ environmentId: STUDIO, projectId: "ryco" });
  });

  it("asks only the machines the person owns", async () => {
    const { host, machine, add } = current;
    add(LAPTOP, "Laptop", "client");
    const list = host.open("list", everywhere);
    await settle();
    expect(machine.snapshot).not.toHaveBeenCalled();
    expect(list.read().state.empty?.action).toBe("machines");
  });

  it("says so where a machine has Agent Control off", async () => {
    const { host, add } = current;
    add(STUDIO, "Studio", "owner", false);
    const list = host.open("list", everywhere);
    await settle();
    expect(list.read().state.empty?.title).toBe("Agent Control is off");
  });

  it("keeps showing what it read while the machine is away, and changes nothing then", async () => {
    const { host, add } = current;
    add(STUDIO, "Studio");
    const list = host.open("list", everywhere);
    await settle();
    host.goOffline(STUDIO);
    await settle();
    expect(list.read().state.notice).toContain("Studio is not connected");
    expect(list.read().lists.rows).toMatchObject([{ canSwitch: false }]);
    const { error } = await host.run("setOn", { reference: morning, isOn: false });
    expect(error?.code).toBe("refused");
  });
});

describe("what a row says", () => {
  const rowOf = async (fields: Record<string, unknown>, runs: unknown[] = []) => {
    const { host, machine, add } = current;
    machine.automations = [automation(fields)];
    machine.runs = runs;
    add(STUDIO, "Studio");
    const list = host.open("list", everywhere);
    await settle();
    return list.read().lists.rows[0];
  };

  it("has a run that failed in red", async () => {
    expect(await rowOf({}, [run("r1", "failed")])).toMatchObject({
      last: "Last run 5m ago: Failed",
      lastTone: "danger",
    });
  });

  it("says so where there was none yet", async () => {
    expect(await rowOf({})).toMatchObject({ last: "Has not run yet", lastTone: "quiet" });
  });

  it("has nothing to turn on once it ended", async () => {
    const past = { ...definition(), schedule: { kind: "once", runAt: minutesAgo(3 * 24 * 60) } };
    expect(await rowOf({ definition: past, nextRunAt: null })).toMatchObject({
      hasSwitch: false,
      next: "No runs left. It ended Jan 11.",
      nextTone: "quiet",
    });
  });

  it("knows one that a webhook starts, on and off", async () => {
    const webhook = { ...definition(), schedule: { kind: "webhook" } };
    expect(await rowOf({ definition: webhook, nextRunAt: null })).toMatchObject({
      cadence: "When its webhook is called",
      next: "Waiting for the next call",
      hasSwitch: true,
      isOn: true,
    });
    const topic = current.host.open("detail", morning);
    await settle();
    expect(topic.read().state.detail).toMatchObject({
      switchLabel: "Answers its webhook",
      when: [
        { label: "Runs when", value: "Its webhook is called" },
        { label: "Last call", value: "Not called yet" },
      ],
    });
    current.machine.automations = [
      automation({
        definition: { ...webhook, enabled: false },
        enabled: false,
        nextRunAt: null,
      }),
    ];
    current.machine.runs = [run("r1", "completed")];
    await current.host.run("refresh", {});
    await settle();
    const { detail } = topic.read().state;
    expect(detail).toMatchObject({ isOn: false, state: "Paused" });
    expect(detail?.when[1]).toMatchObject({
      label: "Last call",
      value: expect.stringMatching(/^Thread started|^Dispatched|^Completed|^Started/),
    });
  });
});

describe("the switch", () => {
  it("moves at once, proposes the change, and goes back when the machine refuses", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    const list = host.open("list", everywhere);
    await settle();
    let refuse = (_error: Error) => {};
    machine.command.mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    const answer = host.run("setOn", { reference: morning, isOn: false });
    await settle();
    expect(list.read().lists.rows).toMatchObject([{ isOn: false, canSwitch: false }]);
    expect(machine.command.mock.calls[0]?.[0]).toMatchObject({
      kind: "save",
      automationId: "morning",
      expectedRevision: 3,
      definition: { enabled: false },
    });
    refuse(new Error("The project has too many automations."));
    expect((await answer).error).toMatchObject({
      code: "refused",
      message: "The project has too many automations.",
    });
    await settle();
    expect(list.read().lists.rows).toMatchObject([{ isOn: true }]);
  });

  it("reads the machine again when it has another one, so that the next try works", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    host.open("list", everywhere);
    await settle();
    machine.automations = [automation({ revision: 4 })];
    machine.command.mockRejectedValueOnce(new Error("Schedule changed."));
    const setOff = () => host.run("setOn", { reference: morning, isOn: false });
    expect((await setOff()).error?.code).toBe("refused");
    await settle();
    void setOff();
    await settle();
    expect(machine.command.mock.lastCall?.[0]).toMatchObject({ expectedRevision: 4 });
  });
});

describe("a change that waits", () => {
  const pause = () => ({
    proposalId: "pause-1",
    requestId: "request-1",
    status: "pending-user-approval",
    createdAt: minutesAgo(1),
    updatedAt: minutesAgo(1),
    expiresAt: inMinutes(10),
    plan: {
      kind: "updateAutomation",
      automationId: "morning",
      before: { definition: definition(), revision: 3 },
      after: definition(false),
    },
  });

  it("shows the switch where it will be, with both answers", async () => {
    const { host, machine, add } = current;
    machine.proposals = [pause()];
    add(STUDIO, "Studio");
    const list = host.open("list", everywhere);
    await settle();
    expect(list.read().lists.rows).toMatchObject([
      { isOn: false, canSwitch: true, decision: { proposalId: "pause-1", isEnabled: true } },
    ]);
  });

  it("is taken back by the switch, without another change", async () => {
    const { host, machine, add } = current;
    machine.proposals = [pause()];
    add(STUDIO, "Studio");
    host.open("list", everywhere);
    await settle();
    const { error } = await host.run("setOn", { reference: morning, isOn: true });
    expect(error).toBeUndefined();
    expect(machine.rejectProposal).toHaveBeenCalledWith({ proposalId: "pause-1" });
    expect(machine.command).not.toHaveBeenCalled();
  });
});

describe("a run that waits", () => {
  it("is on top of the list and starts once it is approved", async () => {
    const { host, machine, add } = current;
    machine.runs = [run("due", "pending-approval")];
    add(STUDIO, "Studio");
    const list = host.open("list", everywhere);
    await settle();
    expect(list.read().state.waiting).toMatchObject([
      { id: "proposal-due", title: "Morning review", approve: "Run now", isEnabled: true },
    ]);
    const { error } = await host.run("decide", {
      reference: morning,
      proposalId: "proposal-due",
      isApproved: true,
    });
    expect(error).toBeUndefined();
    expect(machine.acceptProposal).toHaveBeenCalledWith({ proposalId: "proposal-due" });
  });

  it("is not answered twice, nor when it is not that automation's", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    host.open("list", everywhere);
    await settle();
    const { error } = await host.run("decide", {
      reference: morning,
      proposalId: "another",
      isApproved: true,
    });
    expect(error?.code).toBe("refused");
    expect(machine.acceptProposal).not.toHaveBeenCalled();
  });
});

describe("a change the machine could not make", () => {
  it("is named on top of the list, also where nothing else is left of it", async () => {
    const { host, machine, add } = current;
    machine.automations = [];
    machine.proposals = [
      {
        proposalId: "create-1",
        requestId: "request-1",
        status: "failed",
        createdAt: minutesAgo(2),
        updatedAt: minutesAgo(1),
        expiresAt: inMinutes(10),
        plan: { kind: "createAutomation", automationId: "new", definition: definition() },
        result: {
          outcome: "failed",
          failedAt: minutesAgo(1),
          error: { message: "Its start has passed." },
        },
      },
    ];
    add(STUDIO, "Studio");
    const list = host.open("list", everywhere);
    await settle();
    expect(list.read().state.failed).toMatchObject([
      { id: "create-1", title: "“Morning review” could not be created" },
    ]);
    await host.run("dismiss", { proposalId: "create-1" });
    await settle();
    expect(list.read().state.failed).toEqual([]);
  });
});

describe("the detail", () => {
  it("says what each run does and leads to the chats they started", async () => {
    const { host, machine, add } = current;
    machine.runs = [
      run("r1", "completed", { threadIds: ["t1"], unread: true }),
      run("r2", "rejected"),
    ];
    add(STUDIO, "Studio");
    const topic = host.open("detail", morning);
    await settle();
    const { state, lists } = topic.read();
    expect(state.detail).toMatchObject({
      title: "Morning review",
      place: "ryco · Studio",
      prompt: "Review what changed.",
      canChange: true,
    });
    expect(state.detail?.facts.find((fact) => fact.id === "model")?.value).toContain("GPT-5");
    expect(lists.runs.find((entry) => entry.id === "r1")).toMatchObject({
      chat: { environmentId: STUDIO, threadId: "t1" },
      detail: "Fix CI",
      isUnread: true,
    });
    await host.run("openedRun", { reference: morning, runId: "r1" });
    expect(machine.command.mock.calls[0]?.[0]).toMatchObject({ kind: "read", unread: false });
  });

  it("waits for the first answer, and says that a machine is away", async () => {
    const { host, machine, add } = current;
    machine.snapshot.mockReturnValue(new Promise(() => {}));
    add(STUDIO, "Studio");
    const topic = host.open("detail", morning);
    expect(topic.read().state).toMatchObject({ missing: null, loading: "Loading automation…" });
    await settle();
    expect(topic.read().state).toMatchObject({ missing: null, loading: "Loading automation…" });
    host.goOffline(STUDIO);
    await settle();
    expect(topic.read().state.missing?.title).toBe("Studio is not connected");
  });

  it("shows other days, another end and another approval in a change that waits", async () => {
    const { host, machine, add } = current;
    const days = (weekdays: number[], end: number) => ({
      ...definition(),
      schedule: {
        kind: "calendar",
        startsAt: inMinutes(60),
        endsAt: new Date(NOW + end * DAY).toISOString(),
        timeZone: "UTC",
        localTime: "11:00",
        weekdays,
      },
    });
    machine.automations = [automation({ definition: days([1, 2, 3, 4, 5], 20) })];
    machine.proposals = [
      {
        proposalId: "edit-1",
        requestId: "request-1",
        status: "pending-user-approval",
        createdAt: minutesAgo(1),
        updatedAt: minutesAgo(1),
        expiresAt: inMinutes(10),
        plan: {
          kind: "updateAutomation",
          automationId: "morning",
          before: { definition: days([1, 2, 3, 4, 5], 20), revision: 3 },
          after: { ...days([0, 6], 30), runPolicy: "run-without-asking" },
        },
      },
    ];
    add(STUDIO, "Studio");
    const topic = host.open("detail", morning);
    await settle();
    expect(topic.read().state.detail?.cards[0]?.changes).toMatchObject([
      {
        id: "when",
        before: expect.stringContaining("Every weekday at 11:00"),
        after: expect.stringContaining("Every weekend day at 11:00"),
      },
      { id: "nextRun" },
      { id: "ends", before: "Feb 3", after: "Feb 13" },
      { id: "approval", before: "You approve each run", after: "Runs without asking" },
    ]);
  });

  it("shows a first run that moved while the days stay", async () => {
    const { host, machine, add } = current;
    const from = (startsAt: string, endsAt: string) => ({
      ...definition(),
      schedule: {
        kind: "calendar",
        timeZone: "UTC",
        localTime: "11:00",
        weekdays: [1, 2, 3, 4, 5],
        startsAt,
        endsAt,
      },
    });
    const end = new Date(NOW + 20 * DAY);
    const before = from(inMinutes(0), end.toISOString());
    machine.automations = [automation({ definition: before })];
    machine.proposals = [
      {
        proposalId: "edit-1",
        requestId: "request-1",
        status: "pending-user-approval",
        createdAt: minutesAgo(1),
        updatedAt: minutesAgo(1),
        expiresAt: inMinutes(10),
        plan: {
          kind: "updateAutomation",
          automationId: "morning",
          before: { definition: before, revision: 3 },
          after: from(
            new Date(NOW + 9 * DAY).toISOString(),
            new Date(end.getTime() + 60 * 60_000).toISOString(),
          ),
        },
      },
    ];
    add(STUDIO, "Studio");
    const topic = host.open("detail", morning);
    await settle();
    const changes = topic.read().state.detail?.cards[0]?.changes ?? [];
    expect(changes.map((change) => change.id)).toEqual(["nextRun", "ends"]);
    for (const change of changes) expect(change.before).not.toBe(change.after);
  });

  it("reads a machine again as soon as it is back", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    const topic = host.open("detail", morning);
    await settle();
    host.goOffline(STUDIO);
    await settle();
    machine.automations = [];
    machine.snapshot.mockClear();
    add(STUDIO, "Studio");
    await settle();
    expect(machine.snapshot).toHaveBeenCalled();
    expect(topic.read().state.missing?.title).toBe("Automation not found");
  });

  it("says that it is gone where there is none", async () => {
    const { host, add } = current;
    add(STUDIO, "Studio");
    const topic = host.open("detail", { ...morning, automationId: "none" });
    await settle();
    expect(topic.read().state.missing).not.toBeNull();
  });

  it("proposes to cancel it", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    host.open("detail", morning);
    await settle();
    await host.run("cancel", { reference: morning });
    expect(machine.command.mock.calls[0]?.[0]).toMatchObject({
      kind: "cancel",
      expectedRevision: 3,
    });
  });

  it("says that it is cancelled once this phone approved that", async () => {
    const { host, machine, add } = current;
    machine.proposals = [
      {
        proposalId: "cancel-1",
        requestId: "request-1",
        status: "pending-user-approval",
        createdAt: minutesAgo(1),
        updatedAt: minutesAgo(1),
        expiresAt: inMinutes(10),
        plan: {
          kind: "cancelAutomation",
          automationId: "morning",
          expected: { definition: definition(), revision: 3 },
        },
      },
    ];
    add(STUDIO, "Studio");
    const topic = host.open("detail", morning);
    await settle();
    // A machine leaves out what was cancelled.
    machine.acceptProposal.mockImplementation(async () => {
      machine.automations = [];
      machine.proposals = [];
      return {};
    });
    const answer = host.run("decide", {
      reference: morning,
      proposalId: "cancel-1",
      isApproved: true,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await answer).error).toBeUndefined();
    await host.run("refresh", {});
    await settle();
    expect(topic.read().state.missing?.title).toBe("Automation cancelled");
  });
});

describe("the form", () => {
  const formOf = (mode: "new" | "edit") => ({
    formId: "form",
    environmentId: STUDIO,
    projectId: "ryco",
    mode,
    automationId: mode === "edit" ? "morning" : null,
  });
  const edit = (change: Record<string, unknown>) =>
    current.host.run("edit", { formId: "form", edit: change });

  it("starts with every day at nine, says what is missing, and saves the rest", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    const topic = host.open("editor", formOf("new"));
    await settle();
    expect(topic.read().state.form).toMatchObject({ repeat: "days", isDirty: false });
    expect((await host.run("save", { formId: "form" })).value).toEqual({
      saved: false,
      problem: { field: "title", text: "Give it a short name." },
    });
    await settle();
    expect(topic.read().state.form?.problems.map((problem) => problem.field)).toEqual([
      "title",
      "prompt",
    ]);

    await edit({ kind: "text", field: "title", text: "Weekly notes" });
    await edit({ kind: "text", field: "prompt", text: "Write them." });
    for (const day of [0, 2, 3, 4, 5, 6]) await edit({ kind: "weekday", day });
    // The last day stays: an automation runs on one at least.
    await edit({ kind: "weekday", day: 1 });
    await settle();
    expect(topic.read().state.form?.weekdays.filter((day) => day.isOn)).toHaveLength(1);
    expect((await host.run("save", { formId: "form" })).value).toEqual({
      saved: true,
      problem: null,
    });
    expect(machine.command.mock.calls[0]?.[0]).toMatchObject({
      kind: "save",
      expectedRevision: null,
      definition: {
        execution: { title: "Weekly notes", prompt: "Write them." },
        schedule: { kind: "calendar", weekdays: [1] },
      },
    });
  });

  it("shows the machine's refusal as a sentence and keeps what was written", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    const topic = host.open("editor", formOf("edit"));
    host.open("list", everywhere);
    await settle();
    expect((await host.run("save", { formId: "form" })).value).toMatchObject({
      saved: false,
      problem: { field: null, text: "Nothing was changed." },
    });
    expect(machine.command).not.toHaveBeenCalled();
    await edit({ kind: "text", field: "title", text: "Evening review" });
    machine.command.mockRejectedValue(new Error("This automation changed on another device."));
    expect((await host.run("save", { formId: "form" })).value).toMatchObject({ saved: false });
    await settle();
    expect(topic.read().state.form).toMatchObject({
      title: "Evening review",
      refused: "This automation changed on another device.",
      isSaving: false,
    });
  });

  it("counts as written only once something is, also for one proposed again", async () => {
    const { host, add } = current;
    add(STUDIO, "Studio");
    const topic = host.open("editor", formOf("edit"));
    await settle();
    expect(topic.read().state.form).toMatchObject({
      isDirty: false,
      interval: { value: "2 hours" },
      discard: { title: "Discard your changes?" },
    });
    await edit({ kind: "interval", isLonger: true });
    await settle();
    expect(topic.read().state.form?.isDirty).toBe(true);
    await edit({ kind: "interval", isLonger: false });
    await settle();
    expect(topic.read().state.form?.isDirty).toBe(false);
  });

  it("does not save days that never come, and says so", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    const topic = host.open("editor", formOf("new"));
    await settle();
    await edit({ kind: "text", field: "title", text: "Weekly notes" });
    await edit({ kind: "text", field: "prompt", text: "Write them." });
    // The first run is tomorrow, a Thursday; it ends a day later, before any Monday.
    for (const day of [0, 2, 3, 4, 5, 6]) await edit({ kind: "weekday", day });
    await edit({ kind: "end-after", id: String(DAY) });
    await settle();
    expect(topic.read().state.form?.problems).toMatchObject([{ field: "interval", fix: null }]);
    const { value } = await host.run("save", { formId: "form" });
    expect(value).toMatchObject({ saved: false, problem: { field: "interval" } });
    expect(machine.command).not.toHaveBeenCalled();
  });

  it("keeps the chosen days when the first run moves", async () => {
    const { host, add } = current;
    add(STUDIO, "Studio");
    const topic = host.open("editor", formOf("new"));
    await settle();
    // Mondays, from a Thursday on.
    for (const day of [0, 2, 3, 4, 5, 6]) await edit({ kind: "weekday", day });
    await edit({ kind: "start", at: (topic.read().state.form?.startsAt ?? 0) + 60 * 60_000 });
    await settle();
    const days = topic.read().state.form?.weekdays.filter((day) => day.isOn);
    expect(days).toMatchObject([{ day: 1 }]);
  });

  it("does not save over a change made elsewhere since it opened", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    host.open("editor", formOf("edit"));
    await settle();
    await edit({ kind: "text", field: "title", text: "Evening review" });
    machine.automations = [automation({ revision: 4 })];
    await host.run("refresh", {});
    await settle();
    expect((await host.run("save", { formId: "form" })).value).toMatchObject({
      saved: false,
      problem: { field: null, text: expect.stringContaining("changed elsewhere") },
    });
    expect(machine.command).not.toHaveBeenCalled();
  });

  it("names a new one the same when the answer to its save was lost", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    host.open("editor", formOf("new"));
    await settle();
    await edit({ kind: "text", field: "title", text: "Weekly notes" });
    await edit({ kind: "text", field: "prompt", text: "Write them." });
    machine.command.mockRejectedValueOnce(new Error("The connection was lost."));
    await host.run("save", { formId: "form" });
    expect((await host.run("save", { formId: "form" })).value).toMatchObject({ saved: true });
    const ids = machine.command.mock.calls.map(([command]) => command["automationId"]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it("offers token modes only where the machine's token saving is on", async () => {
    const { host, machine, add } = current;
    add(STUDIO, "Studio");
    const topic = host.open("editor", formOf("new"));
    await settle();
    const tokens = () => topic.read().state.form?.tokenMode;
    const selected = () =>
      tokens()
        ?.choices.filter((each) => each.isSelected)
        .map(({ id }) => id);
    expect(tokens()).toBeNull();
    await edit({ kind: "token-mode", id: "aggressive" });
    await settle();
    expect(topic.read().state.form?.isDirty).toBe(false);

    host.addMachine(STUDIO, "Studio", "owner", (config) => ({
      ...config,
      providers: [provider as ServerProvider],
      settings: {
        ...config.settings,
        agentControl: { ...config.settings.agentControl, enabled: true },
        tokenSaving: true,
        defaultAgentTokenMode: "balanced",
      },
    }));
    await settle();
    expect(tokens()?.choices.map(({ id }) => id)).toEqual(["off", "balanced", "aggressive"]);
    expect(selected()).toEqual(["balanced"]);
    // The default itself is no choice of this automation's own.
    await edit({ kind: "token-mode", id: "balanced" });
    await settle();
    expect(topic.read().state.form?.isDirty).toBe(false);

    await edit({ kind: "token-mode", id: "aggressive" });
    await settle();
    expect(selected()).toEqual(["aggressive"]);
    await edit({ kind: "text", field: "title", text: "Weekly notes" });
    await edit({ kind: "text", field: "prompt", text: "Write them." });
    expect((await host.run("save", { formId: "form" })).value).toMatchObject({ saved: true });
    expect(machine.command.mock.calls[0]?.[0]).toMatchObject({
      definition: { execution: { tokenMode: "aggressive" } },
    });
  });

  it("takes the other machine's own token mode when it moves there", async () => {
    const { host, add } = current;
    for (const [id, label, mode] of [
      [STUDIO, "Studio", "balanced"],
      [LAPTOP, "Laptop", "off"],
    ] as const) {
      add(id, label);
      host.addMachine(id, label, "owner", (config) => ({
        ...config,
        settings: {
          ...config.settings,
          agentControl: { ...config.settings.agentControl, enabled: true },
          tokenSaving: true,
          defaultAgentTokenMode: mode,
        },
      }));
    }
    const topic = host.open("editor", formOf("new"));
    await settle();
    const selected = () =>
      topic.read().state.form?.tokenMode?.choices.find((each) => each.isSelected)?.id;
    await edit({ kind: "token-mode", id: "aggressive" });
    await settle();
    expect(selected()).toBe("aggressive");
    const pick = async (label: string) => {
      const { id } = topic.read().lists.projects.find(({ detail }) => detail === label)!;
      await edit({ kind: "project", id });
      await settle();
    };
    await pick("Laptop");
    expect(selected()).toBe("off");
    await pick("Studio");
    expect(selected()).toBe("balanced");
  });

  it("offers none for runs of a chat, which use that chat's", async () => {
    const { host, add } = current;
    add(STUDIO, "Studio");
    host.addMachine(STUDIO, "Studio", "owner", (config) => ({
      ...config,
      settings: { ...config.settings, tokenSaving: true },
    }));
    const topic = host.open("editor", formOf("new"));
    await settle();
    expect(topic.read().state.form?.tokenMode).not.toBeNull();
    await edit({ kind: "place", id: "chat" });
    await settle();
    expect(topic.read().state.form?.tokenMode).toBeNull();
  });

  it("continues an open chat of the project", async () => {
    const { host, add } = current;
    add(STUDIO, "Studio");
    const topic = host.open("editor", formOf("new"));
    await settle();
    await edit({ kind: "place", id: "chat" });
    await settle();
    expect(topic.read().lists.chats).toMatchObject([{ id: "t1", label: "Fix CI" }]);
    await edit({ kind: "chat", id: "t1" });
    await settle();
    expect(topic.read().state.form).toMatchObject({ chatLabel: "Fix CI", hasModel: false });
    // The same place again asks for nothing.
    await edit({ kind: "place", id: "chat" });
    await edit({ kind: "text", field: "title", text: "Weekly notes" });
    await edit({ kind: "text", field: "prompt", text: "Write them." });
    expect((await host.run("save", { formId: "form" })).value).toMatchObject({ saved: true });
  });

  it("neither offers nor names a temporary chat while the screen is shared", async () => {
    const { host, add } = current;
    add(STUDIO, "Studio");
    host.sync(
      [
        thread("t1", { title: "Fix CI" }),
        thread("t2", {
          title: "Salary question",
          temporary: {
            rule: { afterMinutes: 60, onClose: false, onSettle: false },
            since: minutesAgo(5),
          },
        }),
      ],
      { environmentId: STUDIO, projects: [project("ryco", "ryco")] },
    );
    const topic = host.open("editor", formOf("new"));
    await settle();
    await edit({ kind: "place", id: "chat" });
    await edit({ kind: "chat", id: "t2" });
    await settle();
    expect(topic.read().state.form?.chatLabel).toBe("Salary question");
    host.preferences.updatePreferences({ sharingMode: true });
    await settle();
    expect(topic.read().state.form?.chatLabel).toBe("Private thread");
    expect(topic.read().lists.chats.map(({ id }) => id)).toEqual(["t1"]);
  });
});

describe("the interval's steps", () => {
  it("goes by quarters, then hours, then days, both ways", () => {
    const minutes = (value: number) => value * 60_000;
    expect(steppedInterval(minutes(45), true)).toBe(minutes(60));
    expect(steppedInterval(minutes(60), true)).toBe(minutes(120));
    expect(steppedInterval(minutes(60), false)).toBe(minutes(45));
    expect(steppedInterval(DAY, false)).toBe(23 * minutes(60));
    expect(steppedInterval(DAY, true)).toBe(2 * DAY);
    expect(steppedInterval(minutes(15), false)).toBe(minutes(15));
    expect(steppedInterval(minutes(20), true)).toBe(minutes(30));
  });
});
