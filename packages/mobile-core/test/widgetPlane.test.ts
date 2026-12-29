import type { AgentActivityContentState } from "../src/features/notifications/model/agentActivityModel.ts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually, settle } from "./support/eventually.ts";
import { createFakeWidgets } from "./support/fakeHost.ts";
import { createPhoneHub, launchPhone } from "./support/hubWorld.ts";

/**
 * The Live Activity and the widgets over a Hub and its machines, up to what the host writes, and
 * the card's tokens on their way to the Hub (`docs/live-activity-push.md`).
 */

const PUSH = { topic: "dev.ryco.app.native", environment: "sandbox" } as const;
const TOKEN = "c3".repeat(40);
const START_TOKEN = "d4".repeat(40);

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function world(options: {
  readonly preferences?: Readonly<Record<string, unknown>>;
  readonly hidesPreviews?: boolean;
  readonly liveActivities?: boolean;
  readonly threadsPerNode?: number;
  readonly temporary?: boolean;
}) {
  const hub = await createPhoneHub({
    nodes: 1,
    working: true,
    pushTopics: [PUSH.topic],
    liveActivities: options.liveActivities ?? true,
    ...(options.temporary === undefined ? {} : { temporary: options.temporary }),
    ...(options.threadsPerNode === undefined ? {} : { threadsPerNode: options.threadsPerNode }),
  });
  cleanups.push(hub.dispose);
  const widgets = createFakeWidgets(["agent-activity"]);
  widgets.hidesPreviews = options.hidesPreviews ?? false;
  const phone = await launchPhone(hub, {
    push: PUSH,
    widgets,
    storage: new Map([
      ["ryco.preferences", JSON.stringify({ liveActivitiesEnabled: true, ...options.preferences })],
    ]),
  });
  cleanups.push(phone.dispose);
  phone.signal("live-activity-permission", { allowed: true });
  await phone.signIn();
  const card = () => [...widgets.cards.values()][0] as AgentActivityContentState | undefined;
  const timeline = () =>
    widgets.timelines.get("agent-activity") as
      | {
          readonly entries: ReadonlyArray<{
            readonly content: { readonly state: AgentActivityContentState };
          }>;
        }
      | undefined;
  return { hub, phone, widgets, card, timeline };
}

const ALERTS = { threadAlerts: true, backgroundAlerts: true };

describe("what the Lock Screen shows", () => {
  it("names the running chats, on the card and in the widget, each with its own link", async () => {
    const { hub, card, timeline } = await world({});
    await eventually(() => {
      expect(card()?.counts.running).toBe(2);
      expect(timeline()?.entries[0]?.content.state.rows).toHaveLength(2);
    });
    expect(
      card()!
        .rows.map(({ url }) => url)
        .toSorted(),
    ).toEqual([
      `threads/${hub.environmentIds[0]}/thread-0-0`,
      `threads/${hub.environmentIds[0]}/thread-0-1`,
    ]);
    for (const { title } of card()!.rows) expect(title).toMatch(/\S/u);
  });

  it("holds nothing of a temporary chat, nor of the chats its agent started", async () => {
    const { hub, phone, widgets, card, timeline } = await world({
      temporary: true,
      threadsPerNode: 3,
    });
    // The list of the app shows it; its text says that what follows was not just late.
    await eventually(() => {
      expect(JSON.stringify(phone.list())).toContain("Node 0 thread 0");
      expect(card()?.counts.running).toBe(1);
      expect(timeline()?.entries[0]?.content.state.counts.running).toBe(1);
    });
    await settle();
    expect(card()!.rows.map(({ url }) => url)).toEqual([
      `threads/${hub.environmentIds[0]}/thread-0-2`,
    ]);
    const written = JSON.stringify([...widgets.cards.values(), ...widgets.timelines.values()]);
    expect(written).toContain("Node 0 thread 2");
    for (const gone of ["Node 0 thread 0", "Node 0 thread 1", "thread-0-0", "thread-0-1"]) {
      expect(written).not.toContain(gone);
    }
  });

  it("counts them and names none where iOS never shows previews", async () => {
    const { card, timeline } = await world({ hidesPreviews: true });
    await eventually(() => {
      expect(card()?.counts.running).toBe(2);
      expect(timeline()).toBeDefined();
    });
    for (const state of [card()!, timeline()!.entries[0]!.content.state]) {
      expect(state.rows).toHaveLength(2);
      for (const row of state.rows) {
        expect([row.title, row.project, row.phase]).toEqual(["", null, "running"]);
        expect(row.url).toMatch(/^threads\//u);
      }
    }
  });

  it("takes the names away when previews go while no machine is connected", async () => {
    const { hub, phone, widgets, card, timeline } = await world({});
    await eventually(() => {
      expect(card()).toBeDefined();
      expect(timeline()).toBeDefined();
    });
    hub.setReachable(false);
    await eventually(() =>
      expect(
        phone.list().state.machinePicker.machines.every(({ state }) => state !== "online"),
      ).toBe(true),
    );
    // Being out of reach alone takes nothing away.
    expect(card()?.rows[0]?.title).toMatch(/\S/u);
    expect(timeline()?.entries[0]?.content.state.rows[0]?.title).toMatch(/\S/u);
    phone.signal("app-phase", { phase: "background" });
    widgets.hidesPreviews = true;
    phone.signal("app-phase", { phase: "active" });
    await eventually(() => {
      expect(card()).toBeUndefined();
      expect(timeline()).toBeUndefined();
    });

    hub.setReachable(true);
    await eventually(() => {
      expect(card()?.counts.running).toBe(2);
      expect(timeline()).toBeDefined();
    });
    expect(card()!.rows.map(({ title }) => title)).toEqual(["", ""]);
  });

  it("keeps nothing of a widget that left the screen", async () => {
    const { hub, phone, widgets, timeline } = await world({});
    await eventually(() => expect(timeline()).toBeDefined());
    hub.setReachable(false);
    const comeBack = () => {
      phone.signal("app-phase", { phase: "background" });
      phone.signal("app-phase", { phase: "active" });
    };
    widgets.installed.clear();
    // iOS did not say what is on a screen: nothing is deleted for that.
    widgets.answers = false;
    comeBack();
    await settle();
    expect(timeline()).toBeDefined();
    widgets.answers = true;
    comeBack();
    await eventually(() => expect(timeline()).toBeUndefined());
  });

  it("forgets the chats of a machine that left the list", async () => {
    const { hub, phone, card, timeline } = await world({});
    await eventually(() => {
      expect(card()).toBeDefined();
      expect(timeline()).toBeDefined();
    });
    hub.setListed(0, false);
    await phone.run("hub.refreshMachines", {});
    await eventually(() => {
      expect(card()).toBeUndefined();
      expect(timeline()).toBeUndefined();
    });
  });

  it("says that all is quiet for a machine without chats", async () => {
    const { timeline } = await world({ threadsPerNode: 0 });
    await eventually(() =>
      expect(timeline()?.entries[0]?.content.state.counts).toEqual({
        running: 0,
        needsYou: 0,
        failed: 0,
        done: 0,
      }),
    );
  });

  it("goes with a sign-out", async () => {
    const { phone, widgets, card, timeline } = await world({});
    await eventually(() => {
      expect(card()).toBeDefined();
      expect(timeline()).toBeDefined();
    });
    await phone.run("hub.signOut", {});
    await eventually(() => {
      expect(widgets.cards.size).toBe(0);
      expect(widgets.timelines.size).toBe(0);
    });
    await settle();
    expect(widgets.cards.size + widgets.timelines.size).toBe(0);
  });
});

describe("the tokens of a card", () => {
  it("go to the Hub with the phone's registration, and leave it when the card ends", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const { hub, phone, widgets, card } = await world({ preferences: ALERTS });
    await eventually(() => {
      expect(card()).toBeDefined();
      expect(hub.push.registration).not.toBeNull();
    });
    expect(hub.push.registration).not.toHaveProperty("liveActivityToken");
    const [activityId] = widgets.cards.keys();
    phone.signal("live-activity-token", { activityId, token: TOKEN });
    await eventually(() => {
      expect(hub.push.registration).toMatchObject({
        topic: PUSH.topic,
        token: phone.alerts.token,
        liveActivityToken: TOKEN,
      });
      expect([...hub.push.devices.values()][0]?.liveActivity).toBe(true);
    });
    const rotated = "e5".repeat(40);
    phone.signal("live-activity-token", { activityId, token: rotated });
    await eventually(() => expect(hub.push.registration?.liveActivityToken).toBe(rotated));

    phone.signal("live-activity-token", { activityId, token: null });
    await eventually(() => expect(hub.push.registration).not.toHaveProperty("liveActivityToken"));
    const printed = JSON.stringify(logs.flatMap((log) => log.mock.calls));
    for (const secret of [TOKEN, rotated]) expect(printed).not.toContain(secret);
  });

  it("keep the one that starts cards on the phone until starting by push is turned on", async () => {
    const { hub, phone } = await world({ preferences: ALERTS });
    phone.signal("live-activity-start-token", { token: START_TOKEN });
    await eventually(() => {
      expect(hub.push.registration).not.toBeNull();
      expect(phone.alertSettings().row("live-activity-start")).toBeDefined();
    });
    await settle();
    expect(hub.push.registration).not.toHaveProperty("liveActivityStartToken");
    await phone.alertSettings().set("live-activity-start", true);
    await eventually(() => expect(hub.push.registration?.liveActivityStartToken).toBe(START_TOKEN));
    await phone.alertSettings().set("live-activity-start", false);
    await eventually(() =>
      expect(hub.push.registration).not.toHaveProperty("liveActivityStartToken"),
    );
  });

  it("stay on the phone when the Hub sends no Live Activity updates", async () => {
    const { hub, phone, widgets, card } = await world({
      preferences: ALERTS,
      liveActivities: false,
    });
    await eventually(() => {
      expect(card()).toBeDefined();
      expect(hub.push.registration).not.toBeNull();
    });
    expect(widgets.asksForPush).toBe(false);
    phone.signal("live-activity-token", { activityId: "card-1", token: TOKEN });
    await settle();
    expect(hub.push.registration).not.toHaveProperty("liveActivityToken");
    expect(phone.alertSettings().row("live-activity-start")).toBeUndefined();
  });
});
