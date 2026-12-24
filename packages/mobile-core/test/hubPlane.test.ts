import { EnvironmentId } from "@ryco/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { accessContract } from "../src/features/access/contract.ts";
import type { threadContract } from "../src/features/thread/contract.ts";
import { createPhoneHub, launchPhone } from "./support/hubWorld.ts";

const WAIT = { timeout: 15_000, interval: 20 };
const CHATS = ["Node 0 thread 0", "Node 0 thread 1"];

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  vi.unstubAllGlobals();
});

type Launch = Parameters<typeof launchPhone>[1];

async function world(nodes = 1) {
  const hub = await createPhoneHub({ nodes, threadsPerNode: 2 });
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
    const timeline = phone.subscribe("thread.timeline", {
      environmentId: machine,
      threadId: "thread-0-0",
    });
    await vi.waitFor(() => {
      expect(
        phone.value<(typeof threadContract)["topics"]["timeline"]>(timeline).state,
      ).toMatchObject({ phase: "ready", title: "Node 0 thread 0" });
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
    await phone.hosted.hostedHubController.signOut();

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
