import {
  hostedAccountStore,
  hostedHubController,
  hostedHubStore,
} from "@ryco/client-runtime/authorization";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import { startFakeHost } from "../../../test/support/fakeHost.ts";
import { hubAccount, hubSession } from "../../../test/support/hubFixtures.ts";
import type { hubContract } from "./contract.ts";

type Topics = (typeof hubContract)["topics"];
const PASSWORD = "correct horse battery staple";
const DEVICE = {
  enrollmentId: "enrollment-1",
  enrollmentRevision: 3,
  deviceLabel: "Old phone",
  status: "active",
  platform: "ios",
  appVersion: "0.1.67",
  reportedKeyBacking: "secure-enclave",
  identityFingerprint: "AAAA",
  agreementFingerprint: "BBBB",
  createdAt: 1_800_000_000_000,
  lastUsedAt: null,
  revokedAt: null,
} as never;

let host: ReturnType<typeof startFakeHost>;
let initial: [
  ReturnType<typeof hostedHubStore.getState>,
  ReturnType<typeof hostedAccountStore.getState>,
];

beforeEach(() => {
  initial = [hostedHubStore.getState(), hostedAccountStore.getState()];
  host = startFakeHost();
  hostedHubStore.setState({
    accountStatus: "authenticated",
    account: hubAccount("account-1"),
    session: hubSession("account-1"),
  });
  hostedAccountStore.setState({
    securityStatus: "ready",
    security: {
      passwordConfigured: false,
      totpEnrolled: false,
      email: null,
      emailDeliveryConfigured: false,
      externalIdentities: [],
    } as never,
    e2eeDevices: [DEVICE],
    e2eeDevicesStatus: "ready",
  });
});
afterEach(() => {
  host.dispose();
  hostedHubStore.setState(initial[0], true);
  hostedAccountStore.setState(initial[1], true);
  vi.restoreAllMocks();
});

async function openPage() {
  const id = host.subscribe("hub.account", {});
  await eventually(() => host.value(id));
  const read = () => host.value<Topics["account"]>(id).state;
  await vi.waitFor(() => expect(read().loading).toBe(false));
  return { read };
}

describe("the account's page", () => {
  it("lists the ways to sign in and the devices", async () => {
    const page = await openPage();
    expect(page.read().sections.map(({ id }) => id)).toEqual([
      "passkeys",
      "recovery-codes",
      "password",
      "two-factor",
      "email",
      "devices",
    ]);
    expect(page.read().deleteAccount?.rows.map(({ id }) => id)).toEqual(["delete-account"]);
  });

  it("sets a password without ever sending what was typed back to the app", async () => {
    const setPassword = vi
      .spyOn(hostedHubController, "setPassword")
      .mockResolvedValue({ status: "committed" } as never);
    const page = await openPage();
    await host.run("hub.openAccountPrompt", { row: "set-password" });
    await vi.waitFor(() => expect(page.read().prompt?.id).toBe("set-password"));
    expect(page.read().prompt?.submit?.isEnabled).toBe(false);

    const texts = [
      { id: "text", text: PASSWORD },
      { id: "secondary", text: PASSWORD },
    ];
    await host.run("hub.editAccountPrompt", { prompt: "set-password", texts });
    await vi.waitFor(() => expect(page.read().prompt?.submit?.isEnabled).toBe(true));
    expect(JSON.stringify(page.read())).not.toContain(PASSWORD);
    expect(setPassword).not.toHaveBeenCalled();

    await host.run("hub.submitAccountPrompt", { prompt: "set-password", texts });
    expect(setPassword).toHaveBeenCalledExactlyOnceWith({ password: PASSWORD });
  });

  it("does not start what is not complete, nor a question that is not open", async () => {
    const setPassword = vi
      .spyOn(hostedHubController, "setPassword")
      .mockResolvedValue({ status: "committed" } as never);
    await openPage();
    const texts = [
      { id: "text", text: PASSWORD },
      { id: "secondary", text: "another" },
    ];
    const submit = () => host.run("hub.submitAccountPrompt", { prompt: "set-password", texts });
    await expect(submit()).resolves.toMatchObject({ error: { code: "not-offered" } });
    await host.run("hub.openAccountPrompt", { row: "set-password" });
    await expect(submit()).resolves.toMatchObject({ error: { code: "not-offered" } });
    expect(setPassword).not.toHaveBeenCalled();
  });

  it("closes the question with the session it was asked in", async () => {
    const page = await openPage();
    await host.run("hub.openAccountPrompt", { row: "delete-account" });
    await vi.waitFor(() => expect(page.read().prompt).not.toBeNull());
    hostedHubStore.setState({ accountStatus: "signed-out", account: null, session: null });
    await vi.waitFor(() => expect(page.read().prompt).toBeNull());
    hostedHubStore.setState({
      accountStatus: "authenticated",
      account: hubAccount("account-1"),
      session: hubSession("account-1"),
    });
    await vi.waitFor(() => expect(page.read().sections).not.toEqual([]));
    expect(page.read().prompt).toBeNull();
  });

  it("asks before it revokes a device, and names the enrollment it showed", async () => {
    const revoke = vi
      .spyOn(hostedHubController, "revokeE2eeDevice")
      .mockResolvedValue({ status: "committed" } as never);
    const page = await openPage();
    const device = page.read().sections.at(-1)!.items[0]!;
    expect(device.remove?.confirm?.title).toBe("Revoke this encrypted device?");
    await host.run("hub.removeAccountItem", { item: device.id });
    expect(revoke).toHaveBeenCalledExactlyOnceWith("enrollment-1", {
      expectedEnrollmentRevision: 3,
      reasonCode: "owner_requested",
    });
    await expect(host.run("hub.removeAccountItem", { item: "other" })).resolves.toMatchObject({
      error: { code: "not-offered" },
    });
  });
});
