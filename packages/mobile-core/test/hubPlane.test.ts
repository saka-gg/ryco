import { EnvironmentId } from "@ryco/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { accessContract } from "../src/features/access/contract.ts";
import type { composerContract } from "../src/features/composer/contract.ts";
import type { hubContract } from "../src/features/hub/contract.ts";
import type { threadContract } from "../src/features/thread/contract.ts";
import { createTestClientCache } from "./support/clientCache.ts";
import { eventually, PATIENCE_MS, settle } from "./support/eventually.ts";
import { createPhoneHub, launchPhone } from "./support/hubWorld.ts";

const WAIT = { timeout: PATIENCE_MS, interval: 20 };
const CHATS = ["Node 0 thread 0", "Node 0 thread 1"];

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  vi.unstubAllGlobals();
});

type ThreadTopics = (typeof threadContract)["topics"];
type Launch = Parameters<typeof launchPhone>[1];

type Role = Parameters<typeof createPhoneHub>[0]["role"];

async function world(nodes = 1, role: Role = "operator") {
  const hub = await createPhoneHub({ nodes, threadsPerNode: 2, role });
  cleanups.push(hub.dispose);
  const machine = hub.environmentIds[0]!;
  const launch = async (options?: Launch) => {
    const phone = await launchPhone(hub, options);
    cleanups.push(phone.dispose);
    return phone;
  };
  return {
    hub,
    machine,
    launch,
    /** Signed in, with the machine's chats listed from its own current shell. */
    signedIn: async (options?: Launch) => {
      const phone = await launch(options);
      await phone.signIn();
      await vi.waitFor(() => {
        expect(phone.session(machine)?.sessionStatus).toBe("ready");
        expect(phone.chatsOf(machine)).toEqual(CHATS);
      }, WAIT);
      return phone;
    },
  };
}

const openChannels = (hub: {
  readonly channels: ReadonlyArray<{ readonly open: () => boolean }>;
}) => hub.channels.filter((channel) => channel.open()).length;

describe("the Hub plane in the phone core", () => {
  it("signs in and lists a machine's chats over the encrypted relay", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();

    expect(phone.account()).toBe("authenticated");
    expect(hub.channels.map((channel) => channel.mode())).toEqual(["e2ee"]);
    expect(hub.nodeErrors()).toEqual([]);
    expect(phone.session(machine)?.effectiveRole).toBe("operator");
    // What a build that already ships reads at its next launch.
    expect([...phone.secrets.keys()]).toEqual(["ryco.hostedHub.sessionToken"]);
    expect([...phone.deviceSecrets.keys()].toSorted()).toEqual([
      "ryco.e2ee.accountEnrollmentId.v1",
      "ryco.e2ee.accountTrustDocument.v1",
      "ryco.e2ee.agreementKey.v1",
      "ryco.e2ee.clientPrekeyCertificate.v1",
    ]);
  });

  it("opens a chat on a relayed machine like one on a paired machine", async () => {
    const { machine, signedIn } = await world();
    const phone = await signedIn();
    const chat = { environmentId: machine, threadId: "thread-0-0" };
    const timeline = phone.subscribe("thread.timeline", chat);
    const header = phone.subscribe("thread.header", chat);
    await vi.waitFor(() => {
      expect(phone.value<ThreadTopics["timeline"]>(timeline).state.phase).toBe("ready");
      expect(phone.value<ThreadTopics["header"]>(header).state.title).toBe("Node 0 thread 0");
    }, WAIT);
  });

  it("shows a relayed machine in the Chats tab as one reached through the Hub", async () => {
    const { machine, signedIn } = await world(2);
    const phone = await signedIn();
    await vi.waitFor(() => {
      const { loading, line, machineControl, machinePicker } = phone.list().state;
      expect({ loading, line }).toEqual({ loading: false, line: null });
      expect(machineControl).toMatchObject({ title: "2 machines", detail: "All online" });
      expect(machinePicker.machines).toHaveLength(2);
      expect(machinePicker.machines.find(({ id }) => id === machine)).toMatchObject({
        state: "online",
        // Nothing but the Hub's directory says what this machine is.
        kind: "linux",
      });
    }, WAIT);
    await phone.run("chats.selectMachine", { machineId: machine });
    await vi.waitFor(() => {
      expect(phone.list().state.selectedMachineId).toBe(machine);
      expect(phone.list().lists.rows.filter(({ content }) => content.kind === "chat")).toHaveLength(
        2,
      );
    }, WAIT);
  });

  it("loads machines after a sign-in instead of asking for one", async () => {
    const { hub, machine } = await world();
    let answerDirectory = () => {};
    const directoryHeld = new Promise<void>((resolve) => {
      answerDirectory = resolve;
    });
    const phone = await launchPhone({
      ...hub,
      fetch: async (target, init) => {
        if (new URL(String(target)).pathname === "/api/nodes") await directoryHeld;
        return hub.fetch(target, init);
      },
    });
    cleanups.push(phone.dispose);
    await vi.waitFor(() => {
      expect(phone.list().state.emptyState?.action).toBe("connect-node");
    }, WAIT);
    // It answers once the machines are there.
    const signedIn = phone.signIn();
    const seen: Array<string | undefined> = [];
    const watch = setInterval(() => seen.push(phone.list().state.emptyState?.action), 1);
    cleanups.push(() => clearInterval(watch));
    await vi.waitFor(() => {
      expect(phone.list().state).toMatchObject({
        loading: true,
        emptyState: null,
        line: { text: "Loading machines…", action: null },
      });
    }, WAIT);
    // Without a network nothing is on its way, so nothing says it is.
    phone.signal("network-path", { online: false, path: null });
    await vi.waitFor(() => {
      expect(phone.list().state).toMatchObject({ loading: false });
    }, WAIT);
    phone.signal("network-path", { online: true, path: "wifi" });
    await vi.waitFor(() => {
      expect(phone.list().state).toMatchObject({ loading: true, emptyState: null });
    }, WAIT);
    seen.length = 0;
    answerDirectory();
    expect(await signedIn).toMatchObject({ value: {} });
    await vi.waitFor(() => {
      expect(phone.chatsOf(machine)).toEqual(CHATS);
      expect(phone.list().state).toMatchObject({ loading: false, line: null });
    }, WAIT);
    expect(seen).not.toContain("connect-node");
  });

  it("asks for a machine once the Hub answered that it has none", async () => {
    const { hub } = await world(0);
    const phone = await launchPhone(hub);
    cleanups.push(phone.dispose);
    await phone.signIn();
    await vi.waitFor(() => {
      expect(phone.account()).toBe("authenticated");
      expect(phone.list().state).toMatchObject({
        loading: false,
        line: null,
        emptyState: { action: "connect-node" },
      });
    }, WAIT);
  });

  it("says that a machine is offline", async () => {
    const { hub, signedIn } = await world(2);
    hub.setOnline(1, false);
    const phone = await signedIn();
    await vi.waitFor(() => {
      expect(
        phone.list().state.machinePicker.machines.find(({ id }) => id === hub.environmentIds[1]),
      ).toMatchObject({ state: "offline", stateLabel: "Offline" });
      expect(phone.list().state.line).toMatchObject({ text: "offline", action: "retry" });
    }, WAIT);
  });

  it("lets a viewer read a machine's chats and change none", async () => {
    const { machine, signedIn } = await world(1, "viewer");
    const phone = await signedIn();
    expect(phone.session(machine)?.effectiveRole).toBe("viewer");
    const chat = { environmentId: machine, threadId: "thread-0-0" };
    const row = phone
      .list()
      .lists.rows.find(
        ({ content }) => content.kind === "chat" && content.threadId === chat.threadId,
      )!;
    const until = new Date(Date.now() + 3_600_000).toISOString();
    expect(await phone.run("chats.snoozeUntil", { rowId: row.id, until })).toMatchObject({
      value: { failure: { message: expect.any(String) } },
    });
    const header = phone.subscribe("thread.header", chat);
    await vi.waitFor(() => {
      expect(phone.value<ThreadTopics["header"]>(header).state.title).toBe("Node 0 thread 0");
    }, WAIT);
    expect(await phone.run("thread.rename", { ...chat, title: "Renamed" })).toMatchObject({
      error: { code: "not-ready", message: expect.stringMatching(/your role/u) },
    });
  });

  it("refuses a change while the machine's new session has no current shell", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    const chat = { environmentId: machine, threadId: "thread-0-0" };
    const header = phone.subscribe("thread.header", chat);
    const archiveItem = () =>
      phone
        .value<ThreadTopics["header"]>(header)
        .state.menu.flatMap(({ items, more }) => [...items, ...more])
        .find(({ id }) => id === "archive");
    await vi.waitFor(() => expect(archiveItem()).toMatchObject({ enabled: true }), WAIT);
    const row = phone
      .list()
      .lists.rows.find(
        ({ content }) => content.kind === "chat" && content.threadId === chat.threadId,
      )!;

    const releaseShells = hub.holdShells();
    phone.signal("network-path", { online: false, path: null });
    hub.setReachable(false);
    await vi.waitFor(() => expect(openChannels(hub)).toBe(0), WAIT);
    hub.setReachable(true);
    phone.signal("network-path", { online: true, path: "wifi" });
    // The relay is up again, so only the session itself can refuse.
    await vi.waitFor(() => {
      expect(phone.session(machine)?.transportStatus).toBe("online");
      expect(openChannels(hub)).toBe(1);
    }, WAIT);
    expect(phone.session(machine)?.sessionStatus).not.toBe("ready");

    const refused = { error: { code: "not-ready", message: expect.stringMatching(/./u) } };
    expect(await phone.run("thread.rename", { ...chat, title: "Renamed" })).toMatchObject(refused);
    expect(await phone.run("thread.setArchived", { ...chat, archived: true })).toMatchObject(
      refused,
    );
    expect(
      await phone.run("chats.runAction", { rowId: row.id, actionId: "archive" }),
    ).toMatchObject({ value: { outcome: { kind: "failed" } } });
    expect(archiveItem()?.enabled ?? false).toBe(false);
    expect(phone.list().state.machineControl).toMatchObject({ detail: "Reconnecting" });

    releaseShells();
    await vi.waitFor(() => {
      expect(archiveItem()).toMatchObject({ enabled: true });
      expect(phone.list().state).toMatchObject({
        line: null,
        machineControl: { detail: "Online" },
      });
    }, WAIT);
  });

  it("restores the stored session at the next launch without the sign-in page", async () => {
    const { machine, launch, signedIn } = await world();
    const first = await signedIn();
    first.dispose();

    const signInPage = vi.fn(() => null);
    const { storage, secrets, deviceSecrets, deviceKey } = first;
    const second = await launch({ storage, secrets, deviceSecrets, deviceKey, signInPage });
    await vi.waitFor(() => expect(second.chatsOf(machine)).toEqual(CHATS), WAIT);
    expect(signInPage).not.toHaveBeenCalled();
  });

  it("opens the app on the stored sign-in while the Hub cannot be reached", async () => {
    const { hub, launch, signedIn } = await world();
    const { dispose, storage, secrets, deviceSecrets, deviceKey } = await signedIn();
    dispose();
    hub.setReachable(false);
    const phone = await launch({ storage, secrets, deviceSecrets, deviceKey });
    const gate = phone.subscribe("access.gate", {});
    await vi.waitFor(() => {
      expect(phone.value<(typeof accessContract)["topics"]["gate"]>(gate).state.status).toBe(
        "unlocked",
      );
    }, WAIT);
    // It opens the saved workspace and nothing more.
    expect(phone.account()).not.toBe("authenticated");
    expect([...secrets.keys()]).toEqual(["ryco.hostedHub.sessionToken"]);
  });

  it("lists the chats of every machine at once", async () => {
    const { hub, signedIn } = await world(2);
    const phone = await signedIn();
    await vi.waitFor(() => {
      expect(phone.chatsOf(hub.environmentIds[1]!)).toEqual(["Node 1 thread 0", "Node 1 thread 1"]);
    }, WAIT);
    expect(hub.channels.map((channel) => channel.mode())).toEqual(["e2ee", "e2ee"]);
  });

  it("stays signed out on a device whose key is not in secure hardware", async () => {
    const { createFakeDeviceKey } = await import("./support/fakeHost.ts");
    const { hub, launch } = await world();
    const phone = await launch({ deviceKey: createFakeDeviceKey(false) });
    await phone.signIn();
    expect(phone.account()).not.toBe("authenticated");
    expect(hub.requests).toEqual([]);
  });

  it("keeps the connection through a short app switch", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    const generation = phone.session(machine)?.generation;

    phone.signal("app-phase", { phase: "background" });
    await vi.waitFor(() => expect(phone.stays.size).toBe(1), WAIT);
    phone.signal("app-phase", { phase: "active" });

    await vi.waitFor(() => expect(phone.stays.size).toBe(0), WAIT);
    expect(phone.session(machine)).toMatchObject({ generation, sessionStatus: "ready" });
    expect(hub.channels).toHaveLength(1);
  });

  it("suspends once iOS takes the background time back, and recovers in the foreground", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();

    phone.signal("app-phase", { phase: "background" });
    await vi.waitFor(() => expect(phone.stays.size).toBe(1), WAIT);
    for (const expire of phone.stays) expire();
    await vi.waitFor(() => expect(openChannels(hub)).toBe(0), WAIT);
    expect(phone.session(machine)?.sessionStatus).not.toBe("ready");
    // The list stays; only what it may act on is gone.
    expect(phone.chatsOf(machine)).toEqual(CHATS);

    phone.signal("app-phase", { phase: "active" });
    await vi.waitFor(() => {
      expect(phone.session(machine)?.sessionStatus).toBe("ready");
    }, WAIT);
    expect(openChannels(hub)).toBe(1);
    expect(hub.channels).toHaveLength(2);
    expect(hub.channels[1]!.mode()).toBe("e2ee");
  });

  it("recovers after the network was gone, with one new connection", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();

    phone.signal("network-path", { online: false, path: null });
    hub.setReachable(false);
    await vi.waitFor(() => expect(openChannels(hub)).toBe(0), WAIT);
    expect(phone.session(machine)?.sessionStatus).not.toBe("ready");

    hub.setReachable(true);
    phone.signal("network-path", { online: true, path: "cellular" });
    await vi.waitFor(() => {
      expect(phone.session(machine)?.sessionStatus).toBe("ready");
    }, WAIT);
    expect(hub.channels).toHaveLength(2);
    expect(phone.account()).toBe("authenticated");
  });

  it("lets no stale generation publish readiness, role or mutation authority", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    const { markHostedSessionReady, canAdoptHostedEnvironmentSession } = phone.hosted;
    const environmentId = EnvironmentId.make(machine);
    const sessions = phone.hosted.getHostedEnvironmentSessions();
    const stale = phone.session(machine)!.generation;

    const releaseShells = hub.holdShells();
    phone.signal("network-path", { online: false, path: null });
    hub.setReachable(false);
    await vi.waitFor(() => expect(openChannels(hub)).toBe(0), WAIT);
    hub.setReachable(true);
    phone.signal("network-path", { online: true, path: "wifi" });
    // Connected again under a new generation, whose shell has not come yet.
    await vi.waitFor(() => {
      expect(phone.session(machine)?.generation).toBeGreaterThan(stale);
      expect(phone.session(machine)?.transportStatus).toBe("online");
    }, WAIT);

    const before = phone.session(machine)!;
    markHostedSessionReady(environmentId, stale);
    sessions.role(environmentId, stale, "owner");
    sessions.transportStatus(environmentId, stale, "idle");
    expect(phone.session(machine)).toEqual(before);
    expect(before.sessionStatus).not.toBe("ready");
    expect(canAdoptHostedEnvironmentSession(before)).toBe(false);

    releaseShells();
    await vi.waitFor(() => {
      expect(phone.session(machine)?.sessionStatus).toBe("ready");
    }, WAIT);
    expect(canAdoptHostedEnvironmentSession(phone.session(machine)!)).toBe(true);
  });

  it("clears the account's state on sign-out", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    await phone.run("hub.signOut", {});

    expect(phone.account()).toBe("signed-out");
    await vi.waitFor(() => {
      expect(phone.chatsOf(machine)).toEqual([]);
      expect(phone.session(machine)).toBeUndefined();
      expect(openChannels(hub)).toBe(0);
      expect([...phone.secrets.keys()]).toEqual([]);
    }, WAIT);
    expect(phone.hosted.hostedHubStore.getState()).toMatchObject({
      account: null,
      nodes: [],
      selectedNode: null,
    });
    expect(hub.requests).toContain("POST /api/auth/logout");
  });

  it("expires a session the Hub ended while the app was away", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    phone.signal("network-path", { online: false, path: null });
    hub.setReachable(false);
    await vi.waitFor(() => expect(openChannels(hub)).toBe(0), WAIT);
    hub.endSession();
    hub.setReachable(true);
    phone.signal("network-path", { online: true, path: "wifi" });
    await vi.waitFor(() => {
      expect(phone.account()).toBe("session-expired");
      expect(phone.chatsOf(machine)).toEqual([]);
    }, WAIT);
    expect([...phone.secrets.keys()]).toEqual([]);
  });

  it("asks for a sign-in when the stored session ended before the launch", async () => {
    const { hub, machine, launch, signedIn } = await world();
    const { dispose, storage, secrets, deviceSecrets, deviceKey } = await signedIn();
    dispose();
    hub.endSession();
    const phone = await launch({ storage, secrets, deviceSecrets, deviceKey });
    await vi.waitFor(() => expect([...secrets.keys()]).toEqual([]), WAIT);
    await vi.waitFor(() => expect(phone.account()).toBe("signed-out"), WAIT);
    expect(phone.chatsOf(machine)).toEqual([]);
  });
});

type ComposerTopics = (typeof composerContract)["topics"];

describe("writing to a chat on a Hub machine", () => {
  /** The composer of the machine's first chat, open on screen. */
  const composerOf = async (phone: Awaited<ReturnType<typeof launchPhone>>, machine: string) => {
    const chat = { environmentId: machine, threadId: "thread-0-0" };
    phone.subscribe("thread.timeline", chat);
    const draft = phone.subscribe("composer.draft", chat);
    const state = phone.subscribe("composer.chat", chat);
    const queue = phone.subscribe("composer.queue", chat);
    const read = () => phone.value<ComposerTopics["chat"]>(state).state;
    await vi.waitFor(() => {
      expect(phone.value<ComposerTopics["draft"]>(draft).state.loaded).toBe(true);
      expect(read().phase).toBe("ready");
    }, WAIT);
    return {
      read,
      queued: () => phone.value<ComposerTopics["queue"]>(queue).lists.rows.map(({ text }) => text),
      text: () => phone.value<ComposerTopics["draft"]>(draft).state.text,
      send: (text: string) =>
        phone.run("composer.send", {
          ...chat,
          text,
          revision: phone.value<ComposerTopics["draft"]>(draft).state.revision,
        }),
    };
  };
  const turns = (hub: Awaited<ReturnType<typeof world>>["hub"]) =>
    hub.commands.flatMap(({ type, message }) =>
      type === "thread.turn.start" ? [message?.text] : [],
    );

  it("sends an owner's message through the relay", async () => {
    const { hub, machine, signedIn } = await world(1, "owner");
    const phone = await signedIn();
    const composer = await composerOf(phone, machine);
    await vi.waitFor(
      () =>
        expect(composer.read()).toMatchObject({
          notices: [],
          delivery: "now",
        }),
      WAIT,
    );
    expect(await composer.send("Fix the build")).toMatchObject({ value: { outcome: "sent" } });
    await vi.waitFor(() => expect(turns(hub)).toEqual(["Fix the build"]), WAIT);
    expect(composer.queued()).toEqual([]);
  });

  it("keeps a message until the machine's new session has its shell, then sends it once", async () => {
    const { hub, machine, signedIn } = await world(1, "owner");
    const phone = await signedIn();
    const composer = await composerOf(phone, machine);
    const releaseShells = hub.holdShells();
    phone.signal("network-path", { online: false, path: null });
    hub.setReachable(false);
    await vi.waitFor(() => expect(openChannels(hub)).toBe(0), WAIT);
    hub.setReachable(true);
    phone.signal("network-path", { online: true, path: "wifi" });
    await vi.waitFor(() => {
      expect(phone.session(machine)?.transportStatus).toBe("online");
      expect(openChannels(hub)).toBe(1);
      expect(composer.read().delivery).toBe("later");
    }, WAIT);
    expect(phone.session(machine)?.sessionStatus).not.toBe("ready");

    expect(await composer.send("Deploy")).toMatchObject({ value: { outcome: "saved" } });
    await vi.waitFor(() => expect(composer.queued()).toEqual(["Deploy"]), WAIT);
    expect(turns(hub)).toEqual([]);

    releaseShells();
    await vi.waitFor(() => {
      expect(turns(hub)).toEqual(["Deploy"]);
      expect(composer.queued()).toEqual([]);
    }, WAIT);
    // Nothing brings it out a second time: not even the next message does.
    await vi.waitFor(() => expect(composer.read().delivery).toBe("now"), WAIT);
    await composer.send("And then");
    await vi.waitFor(() => expect(turns(hub)).toContain("And then"), WAIT);
    expect(turns(hub)).toEqual(["Deploy", "And then"]);
  });

  it.each([
    ["connected", true],
    ["out of reach", false],
  ])("neither sends nor keeps a viewer's message while the machine is %s", async (_, online) => {
    const { hub, machine, signedIn } = await world(1, "viewer");
    const phone = await signedIn();
    const composer = await composerOf(phone, machine);
    if (!online) {
      phone.signal("network-path", { online: false, path: null });
      hub.setReachable(false);
      await vi.waitFor(() => expect(openChannels(hub)).toBe(0), WAIT);
    }
    const refused = { kind: "blocked", text: expect.stringMatching(/./u) };
    await vi.waitFor(() => expect(composer.read().notices).toContainEqual(refused), WAIT);
    const reason = composer.read().notices.find(({ kind }) => kind === "blocked")?.text;

    expect(await composer.send("Fix the build")).toMatchObject({ value: { outcome: "kept" } });
    await vi.waitFor(() => {
      expect(composer.text()).toBe("Fix the build");
      expect(composer.read().notices).toContainEqual({ kind: "error", text: reason });
    }, WAIT);
    expect(composer.queued()).toEqual([]);
    expect(turns(hub)).toEqual([]);
  });
});

describe("what an ended account leaves on the phone", () => {
  /** The machine's projects and chats, as rows of the client cache. */
  const savedLists = async (
    { clientCache }: Pick<Awaited<ReturnType<typeof launchPhone>>, "clientCache">,
    machine: string,
  ) =>
    (
      await Promise.all(
        ["environment_envelopes", "environment_threads", "saved_queries"].map((table) =>
          clientCache.getAllAsync(`SELECT 1 FROM ${table} WHERE environment_id = ?`, [machine]),
        ),
      )
    ).flat().length;
  /**
   * A draft in one chat and a message that waits for the machine in the other, beside the
   * machine's saved lists.
   */
  const written = async (
    { hub, machine }: Awaited<ReturnType<typeof world>>,
    phone: Awaited<ReturnType<typeof launchPhone>>,
  ) => {
    const chat = (threadId: string) => ({ environmentId: machine, threadId });
    const draft = phone.subscribe("composer.draft", chat("thread-0-0"));
    await vi.waitFor(
      () => expect(phone.value<ComposerTopics["draft"]>(draft).state.loaded).toBe(true),
      WAIT,
    );
    await vi.waitFor(async () => expect(await savedLists(phone, machine)).toBeGreaterThan(2), WAIT);
    phone.signal("network-path", { online: false, path: null });
    hub.setReachable(false);
    await vi.waitFor(() => expect(openChannels(hub)).toBe(0), WAIT);
    const revision = 0;
    await phone.run("composer.send", { ...chat("thread-0-0"), text: "Waiting text", revision });
    await phone.run("composer.setDraft", { ...chat("thread-0-1"), text: "Unsent text", revision });
    const stored = () => [...phone.storage.values()].join("\n");
    await vi.waitFor(() => {
      expect(stored()).toContain("Waiting text");
      expect(stored()).toContain("Unsent text");
    }, WAIT);
    return stored;
  };
  /** The app is closed with both on the phone; the next launch finds what this one stored. */
  const closedWithBoth = async (hosted: Awaited<ReturnType<typeof world>>) => {
    const phone = await hosted.signedIn({ clientCache: createTestClientCache() });
    const stored = await written(hosted, phone);
    phone.dispose();
    hosted.hub.setReachable(true);
    const { storage, secrets, deviceSecrets, deviceKey, clientCache } = phone;
    return {
      stored,
      relaunch: () => hosted.launch({ storage, secrets, deviceSecrets, deviceKey, clientCache }),
    };
  };
  const nothingLeft = async (
    stored: () => string,
    phone: Parameters<typeof savedLists>[0],
    machine: string,
  ) =>
    await vi.waitFor(async () => {
      expect(await savedLists(phone, machine)).toBe(0);
      expect(stored()).not.toContain("Waiting text");
      expect(stored()).not.toContain("Unsent text");
    }, WAIT);

  it("removes what it kept of a machine taken away while the app was closed", async () => {
    const hosted = await world(2, "owner");
    const { stored, relaunch } = await closedWithBoth(hosted);
    hosted.hub.setListed(0, false);
    const phone = await relaunch();
    await vi.waitFor(() => expect(phone.account()).toBe("authenticated"), WAIT);
    await nothingLeft(stored, phone, hosted.machine);
  });

  it("removes it when another account signs in after the session expired and a relaunch", async () => {
    const hosted = await world(2, "owner");
    const { stored, relaunch } = await closedWithBoth(hosted);
    hosted.hub.endSession();
    const phone = await relaunch();
    await vi.waitFor(() => expect([...phone.secrets.keys()]).toEqual([]), WAIT);
    // The same account may come back: until somebody signs in, both stay.
    expect(stored()).toContain("Waiting text");
    expect(stored()).toContain("Unsent text");
    hosted.hub.setListed(0, false);
    await phone.signIn();
    await vi.waitFor(() => expect(phone.account()).toBe("authenticated"), WAIT);
    await nothingLeft(stored, phone, hosted.machine);
  });

  it("removes it on a sign-out before the Hub listed any machine", async () => {
    const hosted = await world(1, "owner");
    const { stored, relaunch } = await closedWithBoth(hosted);
    const release = hosted.hub.holdDirectory();
    const phone = await relaunch();
    await vi.waitFor(() => expect(phone.account()).toBe("authenticated"), WAIT);
    expect(phone.hosted.hostedHubStore.getState().directoryStatus).not.toBe("ready");
    await phone.run("hub.signOut", {});
    await nothingLeft(stored, phone, hosted.machine);
    release();
  });

  it("starts no session once the core has stopped", async () => {
    const { hub, signedIn } = await world();
    const { dispose, storage, secrets, deviceSecrets, deviceKey } = await signedIn();
    dispose();
    const fetched = vi.spyOn(globalThis, "fetch");
    vi.resetModules();
    const { DIRECT_ONLY, startFakeHost } = await import("./support/fakeHost.ts");
    startFakeHost({
      storage,
      secrets,
      deviceSecrets,
      deviceKey,
      config: { ...DIRECT_ONLY, hub: { baseUrl: hub.origin, relyingParty: "hub.example.test" } },
    }).dispose();
    await vi.dynamicImportSettled();
    // A session that did start asks the Hub as soon as it has read this phone's storage.
    await settle();
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
  });

  it("removes drafts and waiting messages on sign-out", async () => {
    const hosted = await world(1, "owner");
    const phone = await hosted.signedIn();
    const stored = await written(hosted, phone);
    await phone.run("hub.signOut", {});
    await nothingLeft(stored, phone, hosted.machine);
  });

  it("keeps both when the session only expired", async () => {
    const hosted = await world(1, "owner");
    const phone = await hosted.signedIn();
    const stored = await written(hosted, phone);
    hosted.hub.endSession();
    hosted.hub.setReachable(true);
    phone.signal("network-path", { online: true, path: "wifi" });
    await vi.waitFor(() => expect(phone.account()).toBe("session-expired"), WAIT);
    // Written after it, so whatever the expiry changed is stored by then as well.
    const elsewhere = { environmentId: hosted.machine, threadId: "thread-0-0" };
    await phone.run("composer.setDraft", { ...elsewhere, text: "Typed later", revision: 1 });
    await vi.waitFor(() => expect(stored()).toContain("Typed later"), WAIT);
    expect(stored()).toContain("Waiting text");
    expect(stored()).toContain("Unsent text");
    expect(await savedLists(phone, hosted.machine)).toBeGreaterThan(2);
  });

  it("shows the lists last seen while the Hub cannot be reached, and allows nothing on them", async () => {
    const hosted = await world(1, "owner");
    const phone = await hosted.signedIn({ clientCache: createTestClientCache() });
    await vi.waitFor(
      async () => expect(await savedLists(phone, hosted.machine)).toBeGreaterThan(2),
      WAIT,
    );
    phone.dispose();
    hosted.hub.setReachable(false);
    const { storage, secrets, deviceSecrets, deviceKey, clientCache } = phone;
    const again = await hosted.launch({ storage, secrets, deviceSecrets, deviceKey, clientCache });
    const gate = again.subscribe("access.gate", {});
    type Gate = (typeof accessContract)["topics"]["gate"];
    await vi.waitFor(() => expect(again.value<Gate>(gate).state.status).toBe("unlocked"), WAIT);
    // The gate can open before the cached list arrives.
    await again.until(() => expect(again.chatsOf(hosted.machine)).toEqual(CHATS));
    const row = again.list().lists.rows.find(({ content }) => content.kind === "chat");
    expect(row).toMatchObject({ content: { environmentId: hosted.machine } });
    const { value } = await again.run("chats.runAction", { rowId: row!.id, actionId: "archive" });
    expect(value).toMatchObject({ outcome: { kind: "failed" } });
    expect(JSON.stringify(again.list().state)).not.toContain("Not verified");
  });

  it("keeps the rows of the Hub's machines while the next start asks for them again", async () => {
    const hosted = await world(1, "owner");
    const phone = await hosted.signedIn({ clientCache: createTestClientCache() });
    await vi.waitFor(
      async () => expect(await savedLists(phone, hosted.machine)).toBeGreaterThan(2),
      WAIT,
    );
    phone.dispose();
    const { storage, secrets, deviceSecrets, deviceKey, clientCache } = phone;
    const again = await hosted.launch({ storage, secrets, deviceSecrets, deviceKey, clientCache });
    const gate = again.subscribe("access.gate", {});
    type Gate = (typeof accessContract)["topics"]["gate"];
    await vi.waitFor(() => expect(again.value<Gate>(gate).state.status).toBe("unlocked"), WAIT);
    const chats = () => again.list().lists.rows.filter(({ content }) => content.kind === "chat");
    await again.until(() => expect(again.chatsOf(hosted.machine)).toEqual(CHATS));
    const first = chats().map(({ id }) => id);
    const seen = new Set<string>();
    await vi.waitFor(
      () => {
        seen.add(
          chats()
            .map(({ id }) => id)
            .join(),
        );
        expect(again.account()).toBe("authenticated");
        expect(again.list().state.machinePicker?.machines ?? []).toMatchObject([
          { state: "online" },
        ]);
      },
      { ...WAIT, interval: 2 },
    );
    expect([...seen]).toEqual([first.join()]);
  });
});

type HubTopics = (typeof hubContract)["topics"];

describe("the Hub on the bridge", () => {
  /** Opens the topics the sign-in screen and the Machines list show. */
  const screens = (phone: Awaited<ReturnType<typeof launchPhone>>) => {
    const session = phone.subscribe("hub.session", {});
    const machines = phone.subscribe("hub.machines", {});
    return {
      session: () => phone.value<HubTopics["session"]>(session).state,
      machines: () => phone.value<HubTopics["machines"]>(machines),
    };
  };

  it("leads from the sign-in screen to the machines", async () => {
    const { hub, machine, launch } = await world(2);
    const phone = await launch();
    const shown = screens(phone);
    await vi.waitFor(() => expect(shown.session().phase).toBe("signed-out"), WAIT);
    expect(shown.session()).toMatchObject({
      title: "Log in or sign up",
      accountTitle: "Not signed in",
      signInMethods: [{ id: "browser", label: "Continue in browser" }],
      signInLabel: "Continue in browser",
      account: null,
      signOut: null,
      canSignOut: false,
      canCancel: false,
    });
    expect(shown.machines().state).toMatchObject({
      phase: "signed-out",
      loading: false,
      empty: { action: { id: "sign-in", label: "Continue in browser" } },
    });

    expect(await phone.signIn()).toMatchObject({
      value: { displayName: expect.stringMatching(/./u) },
    });
    await vi.waitFor(() => {
      expect(shown.session()).toMatchObject({
        phase: "signed-in",
        failure: null,
        title: "Connected to your Hub",
        accountTitle: shown.session().account!.displayName,
        signInLabel: null,
        canSignOut: true,
      });
      expect(shown.session().signOut).toMatchObject({ confirmLabel: "Sign out" });
      expect(shown.machines()).toMatchObject({
        state: { phase: "ready", loading: false, empty: null },
        lists: {
          rows: [
            {
              id: hub.nodeIds[0],
              environmentId: machine,
              online: true,
              trust: "account-trusted",
              blocker: null,
            },
            { id: hub.nodeIds[1], environmentId: hub.environmentIds[1], online: true },
          ],
        },
      });
    }, WAIT);
  });

  it("selects a machine, whose page then says it is in use, and leaves it", async () => {
    const { hub, signedIn } = await world(2);
    const phone = await signedIn();
    const shown = screens(phone);
    const second = { nodeId: hub.nodeIds[1]!, environmentId: hub.environmentIds[1]! };
    const page = phone.subscribe("hub.machine", second);
    const action = () => phone.value<HubTopics["machine"]>(page).state.page?.actions[0];
    await vi.waitFor(() => expect(action()).toMatchObject({ id: "use", enabled: true }), WAIT);

    expect(await phone.run("hub.runMachineAction", { ...second, action: "use" })).toMatchObject({
      value: {},
    });
    await vi.waitFor(() => {
      expect(action()).toMatchObject({ id: "in-use", enabled: false });
      expect(phone.session(second.environmentId)?.sessionStatus).toBe("ready");
      expect(shown.machines().state).toMatchObject({
        canLeave: true,
        status: { label: "Acct trusted", tone: "info", text: "Encrypted · Account trusted" },
      });
    }, WAIT);
    // The page moved on; what it offered a moment ago is refused.
    expect(await phone.run("hub.runMachineAction", { ...second, action: "use" })).toMatchObject({
      error: { code: "not-allowed" },
    });
    await phone.run("hub.leaveMachine", {});
    await vi.waitFor(() => expect(shown.machines().state.canLeave).toBe(false), WAIT);
  });

  it("says what is on its way, and offers nothing while it is", async () => {
    const { hub } = await world(0);
    let answerDirectory = () => {};
    const directoryHeld = new Promise<void>((resolve) => {
      answerDirectory = resolve;
    });
    let answerSignOut = () => {};
    const signOutHeld = new Promise<void>((resolve) => {
      answerSignOut = resolve;
    });
    const phone = await launchPhone({
      ...hub,
      fetch: async (target, init) => {
        const { pathname } = new URL(String(target));
        if (pathname === "/api/nodes") await directoryHeld;
        if (pathname === "/api/auth/logout") await signOutHeld;
        return hub.fetch(target, init);
      },
    });
    cleanups.push(phone.dispose);
    cleanups.push(answerSignOut);
    cleanups.push(answerDirectory);
    const shown = screens(phone);
    const signedIn = phone.signIn();
    await eventually(() => expect(shown.machines().state.loading).toBe(true));
    answerDirectory();
    expect(await signedIn).toMatchObject({ value: {} });
    await eventually(() => {
      expect(shown.session().canSignOut).toBe(true);
      // A Hub without machines: there is nothing here the person could tap.
      expect(shown.machines().state).toMatchObject({
        phase: "ready",
        loading: false,
        empty: { title: expect.stringMatching(/./u), action: null },
      });
    });

    const signedOut = phone.run("hub.signOut", {});
    await eventually(() =>
      expect(shown.session()).toMatchObject({ phase: "signing-out", canSignOut: false }),
    );
    answerSignOut();
    await signedOut;
    await eventually(() => expect(shown.session().phase).toBe("signed-out"));
  });

  it("takes a machine off the Hub for an owner, after saying what that means", async () => {
    const { hub, signedIn } = await world(2, "owner");
    const phone = await signedIn();
    const second = { nodeId: hub.nodeIds[1]!, environmentId: hub.environmentIds[1]! };
    const topic = phone.subscribe("hub.machine", second);
    const page = () => phone.value<HubTopics["machine"]>(topic).state.page;
    await vi.waitFor(() => expect(page()?.enrollment.question).not.toBeNull(), WAIT);
    const { question } = page()!.enrollment;
    expect(question?.title).toBe(`Revoke ${page()!.label}?`);
    expect(question?.facts.map(({ value }) => value)).toContain(second.nodeId);
    expect(question?.consequences).toHaveLength(5);

    const revoked = () => hub.requests.filter((request) => request.endsWith("/revoke"));
    const mixed = { ...second, environmentId: hub.environmentIds[0]! };
    expect(await phone.run("hub.revokeMachine", mixed)).toMatchObject({
      error: { code: "not-allowed" },
    });
    expect(revoked()).toEqual([]);

    expect(await phone.run("hub.revokeMachine", second)).toMatchObject({
      value: { notice: expect.stringContaining("was revoked") },
    });
    expect(revoked()).toEqual([`POST /api/admin/nodes/${second.nodeId}/revoke`]);
    await vi.waitFor(() => expect(page()).toBeNull(), WAIT);
  });

  it("asks in the language of the app before it takes a machine off the Hub", async () => {
    const { hub, signedIn } = await world(2, "owner");
    const phone = await signedIn();
    const at = { nodeId: hub.nodeIds[1]!, environmentId: hub.environmentIds[1]! };
    // The phone's own copy: every launch loads the core anew.
    const { i18n, resolveLocaleSelection } = await import("@ryco/client-runtime/i18n");
    await i18n.select(resolveLocaleSelection("de", []));
    try {
      const topic = phone.subscribe("hub.machine", at);
      const page = () => phone.value<HubTopics["machine"]>(topic).state.page;
      await vi.waitFor(() => expect(page()?.enrollment.question).not.toBeNull(), WAIT);
      const label = page()!.label;
      expect(page()!.enrollment.question?.title).toBe(`${label} widerrufen?`);
      hub.setReachable(false);
      expect(await phone.run("hub.revokeMachine", at)).toMatchObject({
        error: { code: "settled", message: expect.stringMatching(/Gerät|Verbindung/) },
      });
    } finally {
      await i18n.select(resolveLocaleSelection("en", []));
    }
  });

  it("does not offer to ask again once a machine is gone, or may be", async () => {
    const { hub, signedIn } = await world(2, "owner");
    const phone = await signedIn();
    const at = (index: number) => ({
      nodeId: hub.nodeIds[index]!,
      environmentId: hub.environmentIds[index]!,
    });
    // Revoked by somebody else a moment ago.
    hub.setListed(1, false);
    expect(await phone.run("hub.revokeMachine", at(1))).toMatchObject({
      error: { code: "settled", message: expect.stringContaining("already revoked") },
    });
    hub.setReachable(false);
    expect(await phone.run("hub.revokeMachine", at(0))).toMatchObject({
      error: { code: "settled", message: expect.stringContaining("not known here") },
    });
  });

  it("says why a machine cannot be revoked, and refuses it", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    const target = { nodeId: hub.nodeIds[0]!, environmentId: machine };
    const topic = phone.subscribe("hub.machine", target);
    const { hostedHubStore } = phone.hosted;
    const { account } = hostedHubStore.getState();
    hostedHubStore.setState({ account: { ...account!, role: "operator" } });
    await vi.waitFor(() => {
      expect(phone.value<HubTopics["machine"]>(topic).state.page?.enrollment).toMatchObject({
        detail: "Only an owner of this Hub can revoke a node.",
        question: null,
      });
    }, WAIT);
    expect(await phone.run("hub.revokeMachine", target)).toMatchObject({
      error: { code: "not-allowed" },
    });
    expect(hub.requests.filter((request) => request.endsWith("/revoke"))).toEqual([]);
  });

  it("says on a machine's page only once what blocks it", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    const { mobileLinkedDirectAccessStore } =
      await import("../src/hostedHub/linkedDirectAccessState.ts");
    const topic = phone.subscribe("hub.machine", {
      nodeId: hub.nodeIds[0]!,
      environmentId: machine,
    });
    const page = () => phone.value<HubTopics["machine"]>(topic).state.page;
    const notice = (text: string) =>
      mobileLinkedDirectAccessStore.setState({ notice: { [machine]: text } });
    notice("Something else.");
    await eventually(() => {
      expect(page()).toMatchObject({ blocker: null, notices: ["Something else."] });
    });
    phone.signal("network-path", { online: false, path: null });
    await eventually(() => {
      expect(page()?.blocker).not.toBeNull();
      expect(page()?.notices).toContain("Something else.");
    });
    const blocker = page()!.blocker!.message;
    notice(blocker);
    await eventually(() => {
      expect(page()?.blocker?.message).toBe(blocker);
      expect(page()?.notices).not.toContain("Something else.");
    });
    expect(page()?.notices).not.toContain(blocker);
  });

  it("leads with verifying where a machine was not the expected one", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    const target = { nodeId: hub.nodeIds[0]!, environmentId: machine };
    const topic = phone.subscribe("hub.security", target);
    const security = () => phone.value<HubTopics["security"]>(topic).state;
    await eventually(() => expect(security().unverifiedHub?.action?.primary).toBe(false));
    const sessions = await import("../src/hostedHub/e2eeSession.ts");
    const { selection, legacyPermitted } = sessions.getMobileE2eeSessionState(machine);
    sessions.beginMobileE2eeFailClosedSelection({
      classification: { class: "unexpected", clause: "ii" },
      legacyPermitted,
      markerSet: false,
      pinVerified: false,
      selection: selection!,
    });
    await eventually(() => {
      expect(security().situation).not.toBeNull();
      expect(security().unverifiedHub?.action).toMatchObject({ id: "verify", primary: true });
    });
  });

  it("knows no machine by one of its ids alone", async () => {
    const { hub, signedIn } = await world(2);
    const phone = await signedIn();
    const mixed = { nodeId: hub.nodeIds[0]!, environmentId: hub.environmentIds[1]! };
    const page = phone.subscribe("hub.machine", mixed);
    await vi.waitFor(() => {
      expect(phone.value<HubTopics["machine"]>(page).state).toMatchObject({
        loading: false,
        page: null,
      });
    }, WAIT);
    expect(await phone.run("hub.runMachineAction", { ...mixed, action: "use" })).toMatchObject({
      error: { code: "not-allowed" },
    });
  });

  it("says why a sign-in did not happen", async () => {
    const { hub, launch } = await world();
    const closed = await launch({ signInPage: () => null });
    expect(await closed.signIn()).toMatchObject({ error: { code: "closed" } });
    closed.dispose();

    const waiting = await launch({ signInPage: () => new Promise(() => {}) });
    const shown = screens(waiting);
    const attempt = waiting.signIn();
    await vi.waitFor(() => {
      expect(shown.session()).toMatchObject({ phase: "signing-in", canCancel: true });
      // The account's page still leads to the screen that can cancel it.
      expect(shown.session()).toMatchObject({ signInMethods: [], signInLabel: expect.any(String) });
    }, WAIT);
    expect(await waiting.signIn()).toMatchObject({ error: { code: "busy" } });
    await waiting.run("hub.cancelSignIn", {});
    expect(await attempt).toMatchObject({ error: { code: "closed" } });
    await vi.waitFor(() => {
      expect(shown.session()).toMatchObject({ phase: "signed-out", failure: null });
    }, WAIT);
    waiting.dispose();

    hub.setReachable(false);
    const offline = await launch();
    const offlineShown = screens(offline);
    expect(await offline.signIn()).toMatchObject({ error: { code: "failed" } });
    await vi.waitFor(() => {
      expect(offlineShown.session()).toMatchObject({
        phase: "signed-out",
        failure: { message: expect.stringMatching(/could not be verified/u), reason: null },
      });
    }, WAIT);
  });

  it("offers no sign-in without a Hub or without a hardware key", async () => {
    const { createFakeDeviceKey } = await import("./support/fakeHost.ts");
    const { launch } = await world();
    const phone = await launch({ deviceKey: createFakeDeviceKey(false) });
    const shown = screens(phone);
    await vi.waitFor(() => {
      expect(shown.session()).toMatchObject({
        phase: "unavailable",
        unavailableReason: "device-security",
        signInMethods: [],
        signInLabel: null,
        canRetry: true,
      });
    }, WAIT);
    expect(await phone.signIn()).toMatchObject({ error: { code: "unavailable" } });
    phone.dispose();

    vi.resetModules();
    const direct = await import("./support/fakeHost.ts");
    const host = direct.startFakeHost();
    cleanups.push(host.dispose);
    const session = host.subscribe("hub.session", {});
    await vi.waitFor(() => {
      expect(host.value<HubTopics["session"]>(session).state).toMatchObject({
        phase: "unavailable",
        unavailableReason: "not-configured",
        canRetry: false,
      });
    }, WAIT);
  });

  it("blames the phone, not the network, when a saved sign-in's key is gone", async () => {
    const { createFakeDeviceKey } = await import("./support/fakeHost.ts");
    const { launch, signedIn } = await world();
    const { dispose, storage, secrets, deviceSecrets } = await signedIn();
    dispose();
    const deviceKey = createFakeDeviceKey(false);
    const shown = screens(await launch({ storage, secrets, deviceSecrets, deviceKey }));
    await vi.waitFor(() => {
      expect(shown.session()).toMatchObject({
        phase: "unavailable",
        unavailableReason: "device-security",
      });
      expect(shown.machines().state).toMatchObject({ phase: "unavailable", canRetry: false });
    }, WAIT);
  });

  it("asks an unreachable Hub again and keeps the saved sign-in meanwhile", async () => {
    const { hub, launch, signedIn } = await world();
    const { dispose, storage, secrets, deviceSecrets, deviceKey } = await signedIn();
    dispose();
    hub.setReachable(false);
    const phone = await launch({ storage, secrets, deviceSecrets, deviceKey });
    const shown = screens(phone);
    await vi.waitFor(() => {
      expect(shown.session()).toMatchObject({ phase: "unreachable", canRetry: true });
      expect(shown.machines().state).toMatchObject({
        phase: "unreachable",
        empty: { action: { id: "retry", label: "Try again" } },
      });
    }, WAIT);
    hub.setReachable(true);
    await phone.run("hub.retrySession", {});
    await vi.waitFor(() => expect(shown.session().phase).toBe("signed-in"), WAIT);
  });

  it("verifies a machine by its fingerprint and safety number", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    const target = { nodeId: hub.nodeIds[0]!, environmentId: machine };
    const securityTopic = phone.subscribe("hub.security", target);
    const security = () => phone.value<HubTopics["security"]>(securityTopic).state;
    await vi.waitFor(() => {
      expect(security()).toMatchObject({
        loading: false,
        channel: { encrypted: true, label: "Encrypted · Account trusted", symbol: "lock" },
        unverifiedHub: {
          title: "No verified node on this Hub",
          action: { id: "verify", primary: false, confirm: null },
        },
        actions: [],
      });
    }, WAIT);
    // A step of a ceremony nobody opened.
    expect(await phone.run("hub.confirmVerification", target)).toMatchObject({
      error: { code: "not-offered" },
    });

    const topic = phone.subscribe("hub.verification", target);
    const shown = () => phone.value<HubTopics["verification"]>(topic).state;
    await vi.waitFor(() => {
      expect(shown()).toMatchObject({
        loading: false,
        path: "approval",
        approval: { requestLabel: "Request approval", canScan: false },
        switchPathLabel: "Use recovery setup",
        safetyNumber: null,
      });
    }, WAIT);
    // Nothing was requested, so there is no code to scan yet.
    expect(await phone.run("hub.approveWithCode", { ...target, code: "x" })).toMatchObject({
      error: { code: "not-offered" },
    });

    await phone.run("hub.chooseVerificationPath", { ...target, path: "recovery" });
    const { getMobileE2eeSessionState } = await import("../src/hostedHub/e2eeSession.ts");
    const { fingerprint, safetyNumber } = getMobileE2eeSessionState(machine).presented!.display;
    const wrong = `${fingerprint.slice(0, -1)}${fingerprint.endsWith("A") ? "B" : "A"}`;
    await phone.run("hub.enterFingerprint", { ...target, fingerprint: wrong });
    await vi.waitFor(() => {
      expect(shown()).toMatchObject({
        path: "recovery",
        safetyNumber: null,
        comparison: null,
        fingerprint: { value: wrong, error: expect.stringMatching(/not the fingerprint/u) },
      });
    }, WAIT);
    expect(
      await phone.run("hub.acknowledgeComparison", { ...target, safetyNumber, acknowledged: true }),
    ).toMatchObject({ error: { code: "not-offered" } });

    await phone.run("hub.enterFingerprint", { ...target, fingerprint });
    await vi.waitFor(() => {
      expect(shown()).toMatchObject({
        safetyNumber: { value: safetyNumber },
        comparison: { acknowledged: false },
        confirmLabel: null,
      });
    }, WAIT);
    // Never verified without the person's word for the comparison.
    expect(await phone.run("hub.confirmVerification", target)).toMatchObject({
      error: { code: "not-offered" },
    });
    // The word for a number that was on the screen before counts for nothing.
    const earlier = `${safetyNumber.slice(0, -1)}${safetyNumber.endsWith("0") ? "1" : "0"}`;
    const refused = await phone.run("hub.acknowledgeComparison", {
      ...target,
      safetyNumber: earlier,
      acknowledged: true,
    });
    expect(refused).toMatchObject({ error: { code: "number-changed" } });
    expect(refused.error?.message).not.toMatch(/\d/u);
    // The screen says it too, beside the number to compare now.
    await eventually(() =>
      expect(shown()).toMatchObject({
        safetyNumber: { value: safetyNumber },
        comparison: { acknowledged: false },
        confirmLabel: null,
        error: refused.error?.message,
      }),
    );
    expect(await phone.run("hub.confirmVerification", target)).toMatchObject({
      error: { code: "number-changed" },
    });
    await phone.run("hub.acknowledgeComparison", { ...target, safetyNumber, acknowledged: true });
    await eventually(() => {
      expect(shown().confirmLabel).toMatch(/verify this node/u);
      expect(shown().error).toBeNull();
    });
    expect(await phone.run("hub.confirmVerification", target)).toMatchObject({ value: {} });

    await vi.waitFor(() => {
      expect(security().unverifiedHub).toBeNull();
      expect(security().actions.map((action) => action.id)).toContain("forget-identity");
    }, WAIT);
  });

  it("asks for a new comparison when the number changes after one", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    const target = { nodeId: hub.nodeIds[0]!, environmentId: machine };
    const topic = phone.subscribe("hub.verification", target);
    const shown = () => phone.value<HubTopics["verification"]>(topic).state;
    await eventually(() => expect(shown().switchPathLabel).toBe("Use recovery setup"));
    await phone.run("hub.chooseVerificationPath", { ...target, path: "recovery" });
    const sessions = await import("../src/hostedHub/e2eeSession.ts");
    const { selection, presented, classification, legacyPermitted } =
      sessions.getMobileE2eeSessionState(machine);
    const { fingerprint, safetyNumber } = presented!.display;
    await phone.run("hub.enterFingerprint", { ...target, fingerprint });
    await phone.run("hub.acknowledgeComparison", { ...target, safetyNumber, acknowledged: true });
    await eventually(() => expect(shown().confirmLabel).not.toBeNull());

    // The same machine for another account: its fingerprint stays, the number does not.
    sessions.beginMobileE2eeChannel({
      classification: classification!,
      legacyPermitted,
      markerSet: null,
      pinVerified: false,
      previouslyVerified: null,
      trustSource: "account-enrolled",
      selection: {
        ...selection!,
        accountId: `${selection!.accountId}-2`,
        clientIdentityPublicKey: selection!.clientIdentityPublicKey!,
      },
    });
    await eventually(() => expect(shown().confirmLabel).toBeNull());
    // While there is no number, none has changed.
    expect(shown().error).toBeNull();
    const none = new Uint8Array();
    const { nodeIdentityPublicKey, continuityId, policyGeneration } = presented!;
    sessions.observeMobileAccountE2eeStatement(
      {
        kind: "verified",
        anchor: "none",
        selectedSuite: 1,
        // Only the identity and the two fields after it are read here.
        statement: {
          identityPublicKey: nodeIdentityPublicKey,
          continuityId,
          policyGeneration,
          transcript: none,
          signature: none,
          hubOrigin: hub.origin,
          nodeId: target.nodeId,
          identityKeyId: "",
          identityFingerprint: none,
          e2eeVersionMin: 1,
          e2eeVersionMax: 1,
          suiteRegistry: [],
          prekeyCertificate: {
            prekeyId: "",
            agreementPublicKey: none,
            crossSignature: none,
            agreementFingerprint: none,
            createdAt: 0,
            expiresAt: 0,
          },
          continuityChain: [],
          requireE2EE: true,
          requireApprovedClientE2EE: false,
          admittedPatterns: [],
          issuedAt: 0,
          expiresAt: 0,
        },
      },
      machine,
    );
    await eventually(() => {
      expect(shown().safetyNumber?.value).toMatch(/\d/u);
      expect(shown().safetyNumber?.value).not.toBe(safetyNumber);
      expect(shown()).toMatchObject({
        comparison: { acknowledged: false },
        confirmLabel: null,
        error: expect.stringMatching(/number changed/u),
      });
    });
    expect(await phone.run("hub.confirmVerification", target)).toMatchObject({
      error: { code: "number-changed" },
    });
    const number = shown().safetyNumber!.value;
    const compared = { ...target, safetyNumber: number, acknowledged: true };
    expect(await phone.run("hub.acknowledgeComparison", compared)).toMatchObject({ value: {} });
    await eventually(() => {
      expect(shown()).toMatchObject({ comparison: { acknowledged: true }, error: null });
      expect(shown().confirmLabel).not.toBeNull();
    });
  });

  it("asks a machine for approval, warns while it has no number to match, and withdraws the request", async () => {
    const { hub, machine, signedIn } = await world();
    const phone = await signedIn();
    const target = { nodeId: hub.nodeIds[0]!, environmentId: machine };
    const topic = phone.subscribe("hub.verification", target);
    const shown = () => phone.value<HubTopics["verification"]>(topic).state;
    await vi.waitFor(() => {
      expect(shown().approval?.requestLabel).toBe("Request approval");
      expect(shown().message).toMatch(/scan the one-time code/u);
    }, WAIT);

    expect(await phone.run("hub.requestApproval", target)).toMatchObject({ value: {} });
    // This machine admits the phone by its account alone, so it does not present
    // itself for the request: there is no number to compare, and nothing to approve.
    await vi.waitFor(() => {
      expect(shown()).toMatchObject({
        message: expect.stringMatching(/do not approve/u),
        messageTone: "warning",
        approval: null,
        safetyNumber: null,
        cancelRequestLabel: "Cancel request",
      });
    }, WAIT);
    expect(await phone.run("hub.approveWithCode", { ...target, code: "x" })).toMatchObject({
      error: { code: "not-offered" },
    });
    // Its chats are away until then, and the Chats tab leads back to it.
    await vi.waitFor(() => {
      expect(phone.list().state).toMatchObject({
        loading: false,
        machineControl: null,
        needsVerification: {
          title: "Needs verification",
          machines: [
            {
              ...target,
              detail: "Not verified · Online · Operator",
              warning: null,
              accessibilityLabel: expect.stringMatching(/^Verify /u),
            },
          ],
        },
      });
    }, WAIT);
    expect(await phone.run("hub.prepareSecurity", target)).toMatchObject({ value: {} });
    expect(await phone.run("hub.prepareSecurity", { ...target, nodeId: "gone" })).toMatchObject({
      error: { code: "not-allowed" },
    });

    expect(await phone.run("hub.cancelApprovalRequest", target)).toMatchObject({ value: {} });
    await vi.waitFor(() => {
      expect(shown()).toMatchObject({ cancelRequestLabel: null, safetyNumber: null, error: null });
      expect(phone.session(machine)?.sessionStatus).toBe("ready");
      expect(phone.chatsOf(machine)).toEqual(CHATS);
      expect(phone.list().state.needsVerification).toBeNull();
    }, WAIT);
  });

  it("clears every screen on sign-out", async () => {
    const { signedIn } = await world();
    const phone = await signedIn();
    const shown = screens(phone);
    await vi.waitFor(() => expect(shown.machines().lists.rows).toHaveLength(1), WAIT);
    await phone.run("hub.signOut", {});
    await vi.waitFor(() => {
      expect(shown.session()).toMatchObject({ phase: "signed-out", account: null, signOut: null });
      expect(shown.machines()).toMatchObject({
        state: { phase: "signed-out", status: null },
        lists: { rows: [] },
      });
    }, WAIT);
  });
});
