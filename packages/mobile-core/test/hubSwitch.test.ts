import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { settingsContract } from "../src/features/settings/contract.ts";
import { PATIENCE_MS } from "./support/eventually.ts";
import { createPhoneHub, launchPhone } from "./support/hubWorld.ts";

const WAIT = { timeout: PATIENCE_MS, interval: 20 };
const OTHER = "https://other.example.test";
const PROFILE = "ryco.hostedHub.profile.v1";
const TOKEN = "ryco.hostedHub.sessionToken";
const TRUST = "ryco.e2ee.trustDocument.v1";
const PAGE = { page: "hub", environmentId: "", projectId: "", instanceId: "" };

type Page = (typeof settingsContract)["topics"]["page"];

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  vi.unstubAllGlobals();
});

/** A phone signed in to the build's Hub, and a second Hub to go to. */
async function signedInBetweenTwoHubs() {
  const home = await createPhoneHub({ nodes: 1, role: "owner" });
  cleanups.push(home.dispose);
  const other = await createPhoneHub({ nodes: 1, role: "owner", origin: OTHER });
  cleanups.push(other.dispose);
  /** Every request in the order it left, with the token it carried. */
  const sent: Array<{ readonly to: string; readonly authorization: string | null }> = [];
  const storage = new Map<string, string>();
  const phone = await launchPhone(
    {
      ...home,
      fetch: (target, init) => {
        const url = new URL(String(target));
        sent.push({
          to: `${url.origin}${url.pathname}`,
          authorization: new Headers(init?.headers).get("authorization"),
        });
        return (url.origin === OTHER ? other : home).fetch(target, init);
      },
      approveSignIn: (url) => (url.startsWith(OTHER) ? other : home).approveSignIn(url),
    },
    { storage },
  );
  cleanups.push(phone.dispose);
  await phone.signIn();
  await vi.waitFor(() => expect(phone.account()).toBe("authenticated"), WAIT);
  await vi.waitFor(() => {
    expect(phone.session(home.environmentIds[0]!)?.sessionStatus).toBe("ready");
  }, WAIT);

  const trust = await import("../src/platform/e2eeTrustStore.ts");
  // What the person decided about the Hubs, which leaving one must forget for that one alone.
  for (const hubOrigin of [home.origin, "https://third.example.test"]) {
    await trust.mobileE2eeTrustStore.setStrictLegacyPolicy(
      trust.mintE2eeOwnerStrictLegacyDecision({ hubOrigin, policy: "forbid", decidedAt: 1 }),
    );
  }

  const id = phone.subscribe("settings.page", PAGE);
  await vi.waitFor(() => expect(phone.value<Page>(id).lists.sections).toHaveLength(1), WAIT);
  const row = (name: string) =>
    phone
      .value<Page>(id)
      .lists.sections.flatMap(({ rows }) => rows)
      .find((entry) => entry.id === name)!;
  const change = (body: unknown) =>
    phone.run("settings.change", { ...PAGE, row: "domain", change: body });
  return {
    home,
    other,
    phone,
    storage,
    sent,
    row,
    enter: (origin: string) => change({ kind: "prompt", texts: [origin], isOn: false }),
    useDefault: () => change({ kind: "tap" }),
    savedOrigin: () => {
      const saved = storage.get(PROFILE);
      return saved === undefined ? null : (JSON.parse(saved) as { readonly origin: string }).origin;
    },
    token: () => phone.secrets.get(TOKEN) ?? null,
    distrusts: (origin: string) => (phone.deviceSecrets.get(TRUST) ?? "").includes(origin),
  };
}

describe("changing the Hub", () => {
  it("leaves the old Hub in order, then works with the new one", async () => {
    const world = await signedInBetweenTwoHubs();
    const { home, other, phone, sent } = world;
    const oldToken = world.token();
    expect(oldToken).not.toBeNull();
    expect(world.row("domain").confirm?.title).toBe("Change Hub domain?");
    expect(world.row("domain").control).toMatchObject({ asksFirst: true, removeLabel: null });

    const from = sent.length;
    await expect(world.enter(OTHER)).resolves.toEqual({ value: { isDone: false } });

    expect(world.savedOrigin()).toBe(OTHER);
    await vi.waitFor(() => expect(world.row("domain").value).toBe(OTHER), WAIT);
    expect(world.token()).toBeNull();
    expect(phone.account()).not.toBe("authenticated");
    expect(world.distrusts(home.origin)).toBe(false);
    expect(world.distrusts("https://third.example.test")).toBe(true);
    // The new Hub was asked what it is first, and the old one was told goodbye after that.
    const after = sent.slice(from).map(({ to }) => to);
    expect(after[0]).toBe(`${OTHER}/.well-known/ryco-hub`);
    expect(after.indexOf(`${home.origin}/api/auth/logout`)).toBeGreaterThan(0);

    await phone.signIn();
    await vi.waitFor(() => {
      expect(phone.account()).toBe("authenticated");
      expect(other.requests).toContain("GET /api/nodes");
    }, WAIT);
    expect(world.token()).not.toBe(oldToken);
    // No credential of the one Hub ever reaches the other.
    const carried = (origin: string) =>
      new Set(
        sent.flatMap(({ to, authorization }) =>
          to.startsWith(origin) && authorization !== null ? [authorization] : [],
        ),
      );
    expect(carried(home.origin).size).toBeGreaterThan(0);
    expect(carried(OTHER).intersection(carried(home.origin)).size).toBe(0);
    // Once it signed out, nothing went to the Hub that was left.
    const later = sent.slice(from).map(({ to }) => to);
    expect(
      later
        .slice(later.indexOf(`${home.origin}/api/auth/logout`) + 1)
        .filter((to) => to.startsWith(home.origin)),
    ).toEqual([]);
  });

  it("goes back to the build's Hub", async () => {
    const world = await signedInBetweenTwoHubs();
    await world.enter(OTHER);
    await vi.waitFor(() => {
      expect(world.row("domain").control).toMatchObject({ removeLabel: "Use default" });
    }, WAIT);
    await world.phone.signIn();
    await vi.waitFor(() => expect(world.phone.account()).toBe("authenticated"), WAIT);

    await expect(world.useDefault()).resolves.toEqual({ value: { isDone: false } });
    expect(world.savedOrigin()).toBeNull();
    await vi.waitFor(() => expect(world.row("domain").value).toBe(world.home.origin), WAIT);
    expect(world.token()).toBeNull();
    await world.phone.signIn();
    await vi.waitFor(() => expect(world.phone.account()).toBe("authenticated"), WAIT);
  });

  it("changes nothing for an address where no Hub answers", async () => {
    const world = await signedInBetweenTwoHubs();
    const token = world.token();
    await expect(world.enter("https://nobody.example.test")).resolves.toMatchObject({
      error: { code: "failed" },
    });
    expect(world.savedOrigin()).toBeNull();
    expect(world.token()).toBe(token);
    expect(world.phone.account()).toBe("authenticated");
    expect(world.distrusts(world.home.origin)).toBe(true);
  });

  it("leaves a Hub that no longer answers, and keeps nothing of it", async () => {
    const world = await signedInBetweenTwoHubs();
    world.home.setReachable(false);
    await expect(world.enter(OTHER)).resolves.toEqual({ value: { isDone: false } });
    expect(world.savedOrigin()).toBe(OTHER);
    expect(world.token()).toBeNull();
    expect(world.distrusts(world.home.origin)).toBe(false);
  });

  it.each([
    ["the token cannot be cleared", "secrets", TOKEN],
    ["the trust cannot be forgotten", "device-secrets", TRUST],
    ["the new address cannot be saved", "storage", PROFILE],
  ])("stays with the old Hub when %s, and can be tried again", async (_what, _store, key) => {
    const world = await signedInBetweenTwoHubs();
    world.phone.unwritable.add(key);
    await expect(world.enter(OTHER)).resolves.toMatchObject({
      error: {
        code: "failed",
        message: "Ryco could not change the Hub safely. The current profile remains active.",
      },
    });
    expect(world.savedOrigin()).toBeNull();
    expect(world.row("domain").value).toBe(world.home.origin);
    // Signed out already: the phone must not go on as if it still were.
    expect(world.phone.account()).not.toBe("authenticated");

    world.phone.unwritable.clear();
    await expect(world.enter(OTHER)).resolves.toEqual({ value: { isDone: false } });
    expect(world.savedOrigin()).toBe(OTHER);
    expect(world.token()).toBeNull();
    expect(world.distrusts(world.home.origin)).toBe(false);
    await world.phone.signIn();
    await vi.waitFor(() => expect(world.phone.account()).toBe("authenticated"), WAIT);
  });

  it("leaves the saved Hub, not the build's, right after a launch", async () => {
    const world = await signedInBetweenTwoHubs();
    await world.enter(OTHER);
    const { home, other, storage, phone } = world;
    const saved = { secrets: phone.secrets, deviceSecrets: phone.deviceSecrets };
    await phone.dispose();
    const again = await launchPhone(
      {
        ...home,
        fetch: (target, init) =>
          (String(target).startsWith(OTHER) ? other : home).fetch(target, init),
      },
      { storage, ...saved },
    );
    cleanups.push(again.dispose);
    const trust = await import("../src/platform/e2eeTrustStore.ts");
    const forget = vi.spyOn(trust.mobileE2eeTrustStore, "forgetHubOrigin");
    const page = again.subscribe("settings.page", PAGE);
    await vi.waitFor(() => expect(again.value<Page>(page).lists.sections).toHaveLength(1), WAIT);
    // The person was faster than the saved address.
    const profiles = await import("../src/hostedHub/hubProfile.ts");
    profiles.resetMobileHubProfileCacheForTests();
    const change = { kind: "prompt", texts: [home.origin], isOn: false };
    const enter = () => again.run("settings.change", { ...PAGE, row: "domain", change });
    await expect(enter()).resolves.toMatchObject({ error: { code: "not-offered" } });
    expect(forget).not.toHaveBeenCalled();
    // It could not be read, and so looks like none was saved.
    await profiles.hydrateMobileHubProfile({ getItem: () => Promise.reject(new Error("locked")) });
    await expect(enter()).resolves.toEqual({ value: { isDone: false } });
    expect(world.savedOrigin()).toBe(home.origin);
    expect(forget.mock.calls).toEqual([[OTHER]]);
  });
});
