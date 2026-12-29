import {
  hostedAccountStore,
  hostedHubController,
  hostedHubStore,
} from "@ryco/client-runtime/authorization";
import { NativeE2eeEnrollmentId, NativeE2eeEnrollmentRevision } from "@ryco/contracts/native-e2ee";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import { startFakeHost } from "../../../test/support/fakeHost.ts";
import { hubAccount, hubSession } from "../../../test/support/hubFixtures.ts";
import type { hubContract } from "./contract.ts";
import { device } from "./model/encryptedDevices.testSupport.ts";

type Topics = (typeof hubContract)["topics"];
const PASSWORD = "correct horse battery staple";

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
    },
    e2eeDevices: [device],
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
      .mockResolvedValue({ status: "committed" });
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

  it("does not take the person's own deleting for a clear", async () => {
    const page = await openPage();
    await host.run("hub.openAccountPrompt", { row: "set-password" });
    await vi.waitFor(() => expect(page.read().prompt?.id).toBe("set-password"));
    const before = page.read().prompt?.clears;
    for (const text of ["typed", ""]) {
      await host.run("hub.editAccountPrompt", {
        prompt: "set-password",
        texts: [{ id: "text", text }],
      });
    }
    expect(page.read().prompt?.clears).toBe(before);
  });

  it("does not start what is not complete, nor a question that is not open", async () => {
    const setPassword = vi
      .spyOn(hostedHubController, "setPassword")
      .mockResolvedValue({ status: "committed" });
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

  it("shows an authenticator's key as a code and as text, until the question closes", async () => {
    const setup = {
      secretBase32: "JBSWY3DPEHPK3PXP",
      provisioningUri: "otpauth://totp/Ryco:me?secret=JBSWY3DPEHPK3PXP&issuer=Ryco",
    };
    vi.spyOn(hostedHubController, "beginTotpEnrollment").mockImplementation(async () => {
      hostedHubStore.setState({ totpEnrollment: setup });
      return { status: "committed", displayed: true };
    });
    const page = await openPage();
    await host.run("hub.openAccountPrompt", { row: "enroll-totp" });
    await vi.waitFor(() => expect(page.read().prompt?.id).toBe("enroll-totp"));
    expect(page.read().prompt?.setup).toBeNull();
    await host.run("hub.submitAccountPrompt", { prompt: "enroll-totp", texts: [] });
    await vi.waitFor(() =>
      expect(page.read().prompt?.setup).toMatchObject({
        code: setup.provisioningUri,
        key: setup.secretBase32,
      }),
    );
    // Too long to be scanned: the key still is there to be typed.
    hostedHubStore.setState({
      totpEnrollment: { ...setup, provisioningUri: `otpauth://${"a".repeat(1024)}` },
    });
    await vi.waitFor(() => expect(page.read().prompt?.setup).toMatchObject({ code: null }));
    expect(page.read().prompt?.setup?.key).toBe(setup.secretBase32);

    await host.run("hub.dismissAccountPrompt", { prompt: "enroll-totp" });
    await vi.waitFor(() => expect(page.read().prompt).toBeNull());
    expect(hostedHubStore.getState().totpEnrollment).toBeNull();
    expect(JSON.stringify(page.read())).not.toContain(setup.secretBase32);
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
      .mockResolvedValue({ status: "committed" });
    const page = await openPage();
    const item = page.read().sections.at(-1)!.items[0]!;
    expect(item.remove?.confirm?.title).toBe("Revoke this encrypted device?");
    await host.run("hub.removeAccountItem", { item: item.id });
    expect(revoke).toHaveBeenCalledExactlyOnceWith(device.enrollmentId, {
      expectedEnrollmentRevision: device.enrollmentRevision,
      reasonCode: "owner_requested",
    });
    await expect(host.run("hub.removeAccountItem", { item: "other" })).resolves.toMatchObject({
      error: { code: "not-offered" },
    });
  });
});
