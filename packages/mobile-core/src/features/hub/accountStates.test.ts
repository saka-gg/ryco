import { i18n } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import {
  hostedAccountStore,
  hostedHubController,
  hostedHubStore,
  type HostedAccountState,
  type HostedHubPasskey,
} from "@ryco/client-runtime/authorization";
import { NativeE2eeEnrollmentId } from "@ryco/contracts/native-e2ee";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import { startFakeHost } from "../../../test/support/fakeHost.ts";
import { hubAccount, hubSession } from "../../../test/support/hubFixtures.ts";
import { setMobileHostedModeAvailable } from "../../hostedHub/runtimeAvailability.ts";
import { readAccountPage } from "./account.ts";
import type { hubContract } from "./contract.ts";
import { device } from "./model/encryptedDevices.testSupport.ts";

type Topics = (typeof hubContract)["topics"];

const NOW = Date.parse("2036-05-01T10:00:00.000Z");
const DAY = 86_400_000;

/** What the app's UI tests show in place of a Hub, whose account nobody can test with. */
const STATES = "../../../../../apps/ios/UITests/Fixtures/HubAccountStates.snap";

const passkey = (id: string, changes: Partial<HostedHubPasskey>): HostedHubPasskey => ({
  id,
  label: null,
  createdAt: NOW - 40 * DAY,
  lastUsedAt: null,
  backupEligible: true,
  backupState: true,
  revokedAt: null,
  revocationReasonCode: null,
  ...changes,
});

const github = { provider: "github" as const, login: "ada", displayName: "Ada Example" };

const FULL: Partial<HostedAccountState> = {
  passkeysStatus: "ready",
  passkeys: [
    passkey("pk-1", { label: "Ada's iPhone", lastUsedAt: NOW - 3_600_000 }),
    passkey("pk-2", { label: "The security key in the drawer of the office", backupState: false }),
    passkey("pk-3", { revokedAt: NOW - 3 * DAY }),
  ],
  securityStatus: "ready",
  security: {
    passwordConfigured: true,
    totpEnrolled: true,
    email: { address: "ada@example.com", verified: true },
    emailDeliveryConfigured: true,
    externalIdentities: [{ ...github, connectedAt: NOW - 90 * DAY, lastUsedAt: NOW - DAY }],
  },
  accountEmail: {
    email: { address: "ada@example.com", verified: true },
    pendingAddress: "ada.the.first@a-longer-domain.example.com",
    pendingExpiresAt: NOW + DAY,
  },
  externalIdentityConfigurationStatus: "ready",
  externalIdentityConfiguration: {
    version: 1,
    providers: [{ provider: "github", login: true, signup: false, link: true }],
  },
  e2eeDevicesStatus: "ready",
  e2eeDevices: [
    { ...device, deviceLabel: "Ada's iPhone" },
    {
      ...device,
      enrollmentId: NativeE2eeEnrollmentId.make(`enr_${"f".repeat(22)}`),
      deviceLabel: "An old laptop",
      platform: "darwin",
      status: "revoked",
      revokedAt: NOW - DAY,
    },
  ],
};

const EMPTY: Partial<HostedAccountState> = {
  ...FULL,
  passkeys: [],
  security: {
    passwordConfigured: false,
    totpEnrolled: false,
    email: null,
    emailDeliveryConfigured: false,
    externalIdentities: [],
  },
  accountEmail: null,
  e2eeDevices: [],
};

let host: ReturnType<typeof startFakeHost>;
let initial: [
  ReturnType<typeof hostedHubStore.getState>,
  ReturnType<typeof hostedAccountStore.getState>,
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  initial = [hostedHubStore.getState(), hostedAccountStore.getState()];
  host = startFakeHost();
  hostedHubStore.setState({
    accountStatus: "authenticated",
    account: { ...hubAccount("account-1"), displayName: "Ada Example" },
    session: hubSession("account-1"),
  });
});
afterEach(() => {
  setMobileHostedModeAvailable(false);
  host.dispose();
  hostedHubStore.setState(initial[0], true);
  hostedAccountStore.setState(initial[1], true);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("shows every state of the account the app's UI tests are given", async () => {
  hostedAccountStore.setState(FULL);
  // Needs a Hub.
  vi.spyOn(hostedHubController, "cancelExternalIdentityConnection").mockReturnValue(undefined);
  const session = host.subscribe("hub.session", {});
  const account = host.subscribe("hub.account", {});
  await eventually(() => host.value(session));
  const read = () => host.value<Topics["account"]>(account).state;
  await eventually(() => expect(read().loading).toBe(false));
  const readSession = () => host.value<Topics["session"]>(session).state;
  await eventually(() => expect(readSession().phase).not.toBe("starting"));

  const states: Record<string, unknown> = {
    session: readSession(),
  };
  /** The page is `full` or `empty` under every question. */
  const prompts: Record<string, unknown> = {};
  /** Once the app was sent what the core has. */
  const settled = () => vi.waitFor(() => expect(read()).toEqual(readAccountPage()));
  const keep = async (name: string) => {
    await settled();
    states[name] = structuredClone(read());
  };
  const keepPrompt = async (name: string) => {
    await settled();
    prompts[name] = structuredClone(read().prompt);
  };

  const keepPrompts = async (page: string) => {
    await keep(page);
    const { sections, deleteAccount } = read();
    const rows = [...sections, deleteAccount!].flatMap((section) => section.rows);
    for (const { id } of rows) {
      await host.run("hub.openAccountPrompt", { row: id });
      await vi.waitFor(() => expect(read().prompt?.id).toBe(id));
      await keepPrompt(id);
      await host.run("hub.dismissAccountPrompt", { prompt: id });
      await vi.waitFor(() => expect(read().prompt).toBeNull());
    }
  };
  await keepPrompts("full");
  await host.run("hub.removeAccountItem", { item: "pk-2" });
  await keepPrompt("pk-2");
  await host.run("hub.dismissAccountPrompt", { prompt: "revoke-passkey" });

  hostedAccountStore.setState(EMPTY);
  await settled();
  await keepPrompts("empty");

  // Two-factor: the key as a code, and one that cannot be drawn.
  const setup = {
    secretBase32: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",
    provisioningUri:
      "otpauth://totp/Ryco:ada%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Ryco",
  };
  vi.spyOn(hostedHubController, "beginTotpEnrollment").mockImplementation(async () => {
    hostedHubStore.setState({ totpEnrollment: setup });
    return { status: "committed", displayed: true };
  });
  await host.run("hub.openAccountPrompt", { row: "enroll-totp" });
  await host.run("hub.submitAccountPrompt", { prompt: "enroll-totp", texts: [] });
  await vi.waitFor(() => expect(read().prompt?.setup).not.toBeNull());
  await keepPrompt("setup");
  hostedHubStore.setState({
    totpEnrollment: { ...setup, provisioningUri: `otpauth://${"a".repeat(1024)}` },
  });
  await keepPrompt("setup without a code");
  await host.run("hub.dismissAccountPrompt", { prompt: "enroll-totp" });

  // A password: what the Hub is asked, refuses, and took.
  const texts = ["text", "secondary"].map((id) => ({ id, text: "correct horse battery" }));
  let answer: () => void = () => undefined;
  vi.spyOn(hostedHubController, "setPassword").mockImplementation(async () => {
    hostedAccountStore.setState({ actionStatus: "setting-password", errorMessage: null });
    await new Promise<void>((resolve) => (answer = resolve));
    return { status: "committed" };
  });
  const submit = async () => {
    await host.run("hub.submitAccountPrompt", { prompt: "set-password", texts });
    await settled();
  };
  await host.run("hub.openAccountPrompt", { row: "set-password" });
  await submit();
  await keepPrompt("password/busy");
  hostedAccountStore.setState({ actionStatus: "idle", errorMessage: "The Hub is busy." });
  answer();
  await vi.waitFor(() => expect(readAccountPage().prompt?.error).not.toBeNull());
  await keepPrompt("password/refused");
  await submit();
  hostedAccountStore.setState({ actionStatus: "idle", errorMessage: null });
  answer();
  await vi.waitFor(() => expect(readAccountPage().prompt?.submit).toBeNull());
  await keepPrompt("password/saved");
  await host.run("hub.dismissAccountPrompt", { prompt: "set-password" });

  hostedAccountStore.setState({ ...FULL, securityStatus: "stale", passkeysStatus: "stale" });
  await keep("stale");
  hostedAccountStore.setState({
    ...EMPTY,
    security: null,
    securityStatus: "loading",
    passkeysStatus: "loading",
    e2eeDevicesStatus: "loading",
    externalIdentityConfigurationStatus: "loading",
  });
  await keep("asking");
  // As with a Hub: only then does the session show them.
  setMobileHostedModeAvailable(true);
  hostedAccountStore.setState(FULL);
  hostedHubStore.setState({
    recoveryCodes: ["alfa-1111-aaaa", "bravo-2222-bbbb", "charlie-3333-cccc", "delta-4444-dddd"],
  });
  await vi.waitFor(() => expect(readAccountPage().recoveryCodes?.codes).toHaveLength(4));
  await keep("codes");

  // Times are in the language and time zone of whoever runs this.
  const times = localeFormatters(i18n.getSnapshot().selection);
  let text = `${JSON.stringify({ ...states, prompts }, null, 1)}\n`;
  for (const time of [device.createdAt, NOW - DAY]) {
    text = text.replaceAll(times.date(time, "dateTime"), "Apr 1, 2036 at 10:00 AM");
  }
  await expect(text).toMatchFileSnapshot(STATES);
});
