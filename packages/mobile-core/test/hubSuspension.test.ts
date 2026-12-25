import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { installSuspendableClock } from "./support/clock.ts";
import { PATIENCE_MS } from "./support/eventually.ts";
import { createPhoneHub, launchPhone } from "./support/hubWorld.ts";

/**
 * iOS suspends an app in the background: nothing runs, the sockets die, and a
 * lot of time has passed at once. Whatever happened meanwhile, the machines
 * have to come back while the Chats tab simply stays in front.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const TICKET = "/api/native/relay/tickets/account-grant";
const WAIT = { timeout: PATIENCE_MS, interval: 20 };

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  vi.unstubAllGlobals();
});

/** A Keychain that can refuse to be written. */
class Keychain extends Map<string, string> {
  refusals = 0;
  override set(key: string, value: string): this {
    if (this.refusals > 0) {
      this.refusals -= 1;
      throw new Error("It could not be written.");
    }
    return super.set(key, value);
  }
}

async function world() {
  const clock = installSuspendableClock();
  cleanups.push(clock.restore);
  const real = await createPhoneHub({ nodes: 2, threadsPerNode: 2 });
  cleanups.push(real.dispose);
  /** How many of the next ticket requests get no answer, as on a network path that is gone. */
  const lost = { tickets: 0 };
  /** Ticket requests so far, and whether their answers fail this phone's checks. */
  const tickets = { asked: 0, forged: false };
  const answer: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname !== TICKET) return await real.fetch(input, init);
    tickets.asked += 1;
    if (tickets.forged) {
      const ticket = await (await real.fetch(input, init)).json();
      return Response.json({ ...ticket, deviceGrantDigest: "A".repeat(43) });
    }
    if (lost.tickets === 0) return await real.fetch(input, init);
    lost.tickets -= 1;
    return await new Promise((_, reject) =>
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
    );
  };
  const keychain = new Keychain();
  const hub = { ...real, fetch: answer };
  const phone = await launchPhone(hub, { deviceSecrets: keychain });
  cleanups.push(phone.dispose);
  await phone.run("chats.setFocused", { focused: true });
  await phone.signIn();
  const areReady = () =>
    hub.environmentIds.every((id) => phone.session(id)?.sessionStatus === "ready");
  const comeBack = async () => {
    await vi.waitFor(() => expect(areReady()).toBe(true), WAIT);
    await vi.waitFor(() => expect(phone.list().state.machinesStatus).toBe("2 online"), WAIT);
    await vi.waitFor(() => expect(phone.list().state.connection).toBeNull(), WAIT);
  };
  /**
   * Lets time pass until `done`: a second at a time, and slow enough that work under way, which
   * takes its real time, does not run into its deadlines.
   */
  const passUntil = (done: () => boolean) =>
    vi.waitFor(
      () => {
        if (done()) return;
        clock.skip(SECOND);
        expect(done()).toBe(true);
      },
      { timeout: PATIENCE_MS, interval: 200 },
    );
  const leave = async (stay: "granted" | "expired") => {
    phone.signal("app-phase", { phase: "background" });
    await vi.waitFor(() => expect(phone.stays.size).toBe(1), WAIT);
    if (stay === "granted") return;
    for (const expire of phone.stays) expire();
    await vi.waitFor(
      () => expect(hub.channels.filter((channel) => channel.open())).toHaveLength(0),
      WAIT,
    );
  };
  await comeBack();
  return { clock, hub, phone, lost, tickets, keychain, areReady, comeBack, passUntil, leave };
}

describe("a phone that was suspended", () => {
  for (const { stay, away, report, timers } of [
    { stay: "granted", away: 6 * SECOND, report: "after", timers: "late" },
    { stay: "granted", away: 2 * MINUTE, report: "never", timers: "late" },
    // The clock went on, the timers did not: a phone that was asleep.
    { stay: "granted", away: 20 * MINUTE, report: "never", timers: "paused" },
    { stay: "granted", away: 20 * MINUTE, report: "before", timers: "late" },
    { stay: "expired", away: 20 * MINUTE, report: "after", timers: "paused" },
    { stay: "expired", away: 50 * MINUTE, report: "never", timers: "late" },
  ] as const) {
    it(`has its machines back: ${away / SECOND} s away, stay ${stay}, sockets report ${report}, timers ${timers}`, async () => {
      const { clock, hub, phone, comeBack, leave } = await world();
      await leave(stay);
      const tell = hub.loseSockets();
      clock.skip(away, timers === "late");
      if (report === "before") tell();
      phone.signal("app-phase", { phase: "active" });
      if (report === "after") setTimeout(tell, 50);
      await comeBack();
    });
  }

  it("has them back on another network, and after coming back without one", async () => {
    const { clock, hub, phone, comeBack, leave } = await world();
    phone.signal("network-path", { online: true, path: "wifi" });
    await leave("expired");
    hub.loseSockets();
    clock.skip(20 * MINUTE);
    phone.signal("app-phase", { phase: "active" });
    phone.signal("network-path", { online: true, path: "cellular" });
    await comeBack();

    await leave("expired");
    hub.loseSockets();
    clock.skip(20 * MINUTE);
    phone.signal("network-path", { online: false, path: null });
    phone.signal("app-phase", { phase: "active" });
    phone.signal("network-path", { online: true, path: "wifi" });
    await comeBack();
  });

  it("asks again when the Hub's first answers never arrive", async () => {
    const { clock, phone, lost, areReady, comeBack, passUntil, leave } = await world();
    await leave("expired");
    clock.skip(20 * MINUTE);
    lost.tickets = 2;
    phone.signal("app-phase", { phase: "active" });
    await vi.waitFor(() => expect(lost.tickets).toBe(0), WAIT);
    expect(phone.list().state.machinesStatus).toBe("Reconnecting…");
    expect(phone.list().state.connection).toEqual({
      label: "Reconnecting…",
      busy: true,
      canRetry: false,
    });
    await passUntil(areReady);
    await comeBack();
  });

  it("asks again when the Keychain refused to be written", async () => {
    const { clock, phone, keychain, areReady, comeBack, passUntil, leave } = await world();
    await leave("expired");
    clock.skip(20 * MINUTE);
    keychain.refusals = 2;
    phone.signal("app-phase", { phase: "active" });
    await vi.waitFor(() => expect(keychain.refusals).toBe(0), WAIT);
    await passUntil(areReady);
    await comeBack();
  });

  it("offers to try again while it goes wrong, and does so at once", async () => {
    const { clock, phone, lost, comeBack, passUntil, leave } = await world();
    await leave("expired");
    clock.skip(20 * MINUTE);
    lost.tickets = Infinity;
    phone.signal("app-phase", { phase: "active" });
    await passUntil(() => phone.list().state.connection?.canRetry === true);
    expect(phone.list().state.machinesStatus).toBe("Reconnecting…");
    lost.tickets = 0;
    await phone.run("chats.retryConnections", {});
    await comeBack();
  });

  it("asks a machine whose answer fails a check again only when the person does", async () => {
    const { clock, phone, tickets, comeBack, passUntil, leave } = await world();
    await leave("expired");
    tickets.forged = true;
    // One for each of the two machines, on the first return only.
    for (const asked of [2, 0, 0]) {
      const before = tickets.asked;
      // The machines' grants outlast all of it.
      clock.skip(5 * MINUTE);
      phone.signal("app-phase", { phase: "active" });
      await passUntil(() => phone.list().state.connection?.canRetry === true);
      await passUntil(() => phone.list().state.machinesStatus !== "Reconnecting…");
      const seconds = vi.fn(() => seconds.mock.calls.length > 30);
      await passUntil(seconds);
      expect(phone.list().state.connection).toEqual({
        label: "Could not connect to your machines.",
        busy: false,
        canRetry: true,
      });
      expect(phone.list().state.machinesStatus).toBe("0 online");
      expect(tickets.asked - before).toBe(asked);
      phone.signal("app-phase", { phase: "background" });
    }
    phone.signal("app-phase", { phase: "active" });
    tickets.forged = false;
    await phone.run("chats.retryConnections", {});
    await comeBack();
  });
});
