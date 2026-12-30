import {
  hostedAccountStore,
  hostedHubStore,
  HOSTED_CONNECTION_STATUS_INDICATORS,
  HOSTED_CONNECTION_STATUS_TEXTS,
} from "@ryco/client-runtime/authorization";
import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import { startFakeHost } from "../../../test/support/fakeHost.ts";
import { hubAccount, hubNode, hubSession } from "../../../test/support/hubFixtures.ts";
import type { hubContract } from "./contract.ts";
import { device } from "./model/encryptedDevices.testSupport.ts";
import { deriveHubNodeSectionModel, hubMachineBlocker } from "./model/hubMachinesModel.ts";
import { localizeStatus } from "./status.ts";
import { englishHubText, hubText } from "./texts.ts";

type Topics = (typeof hubContract)["topics"];

afterEach(async () => {
  await i18n.select(resolveLocaleSelection("en", []));
});

it("keeps every English status and its spoken form in step with the shared runtime", () => {
  for (const text of HOSTED_CONNECTION_STATUS_TEXTS) {
    expect(localizeStatus(text, englishHubText)).toEqual({
      label: HOSTED_CONNECTION_STATUS_INDICATORS[text].shortLabel,
      text,
    });
  }
});

it("keeps account trust distinct from local verification and legacy connections in German", async () => {
  await i18n.select(resolveLocaleSelection("de", []));
  const t = hubText();
  expect(localizeStatus("Legacy connection", t).text).toBe("Legacy-Verbindung");
  expect(localizeStatus("Encrypted · Account trusted", t).text).toBe(
    "Verschlüsselt · Vom Konto bestätigt",
  );
  expect(localizeStatus("Encrypted · Verified locally", t).text).toBe(
    "Verschlüsselt · Lokal verifiziert",
  );

  const node = hubNode("1", { label: "Studio" });
  const state = {
    ...hostedHubStore.getState(),
    nodes: [node],
    accountStatus: "authenticated",
    directoryStatus: "ready",
    browserStatus: "current",
  } as const;
  const section = deriveHubNodeSectionModel({
    t,
    state,
    available: true,
    e2eeStatus: "unavailable",
    trustByEnvironmentId: new Map([[node.environmentId, "identity-conflict"]]),
    actions: {
      selectNode: vi.fn(),
      returnToDirectory: vi.fn(),
      refreshDirectory: vi.fn(),
      retrySelectedNode: vi.fn(),
    },
    onSignIn: vi.fn(),
  });
  expect(section.rows[0]?.facts).toMatchObject({
    role: "Besitzer",
    trustDetail: "Identität geändert",
    primary: null,
  });
  expect(hubMachineBlocker(state, node, "identity-conflict", t)).toEqual({
    code: "identity-changed",
    message: "Studio meldet eine andere Identität. Verifiziere sie vor der Nutzung.",
  });
});

it("switches the open account, machine and verification topics without dropping a draft", async () => {
  const priorHub = hostedHubStore.getState();
  const priorAccount = hostedAccountStore.getState();
  const host = startFakeHost();
  try {
    hostedHubStore.setState({
      accountStatus: "authenticated",
      account: hubAccount("account-1"),
      session: hubSession("account-1"),
      nodes: [],
      directoryStatus: "ready",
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
      e2eeDevicesStatus: "ready",
      e2eeDevices: [device],
    });
    const target = { nodeId: "gone", environmentId: "gone" };
    const account = host.subscribe("hub.account", {});
    const machine = host.subscribe("hub.machine", target);
    const security = host.subscribe("hub.security", target);
    const verify = host.subscribe("hub.verification", target);
    const session = host.subscribe("hub.session", {});
    const read = () => host.value<Topics["account"]>(account).state;
    await eventually(() => expect(read().loading).toBe(false));
    await host.run("hub.openAccountPrompt", { row: "set-password" });
    await host.run("hub.editAccountPrompt", {
      prompt: "set-password",
      texts: [
        { id: "text", text: "example input" },
        { id: "secondary", text: "mismatch" },
      ],
    });
    await vi.waitFor(() => expect(read().prompt?.notice).toBe("The two entries do not match."));
    const clears = read().prompt?.clears;

    await i18n.select(resolveLocaleSelection("de", []));
    await vi.waitFor(() => {
      expect(read().prompt).toMatchObject({
        title: "Passwort festlegen oder ändern",
        notice: "Die Eingaben stimmen nicht überein.",
        clears,
      });
      expect(read().prompt?.fields[0]).toMatchObject({ label: "Neues Passwort", isEmpty: false });
      const devices = read().sections.find((section) => section.id === "devices");
      expect(devices?.title).toBe("Verschlüsselte Geräte");
      expect(devices?.items[0]?.facts[0]?.label).toBe("Registrierung");
      expect(devices?.items[0]?.remove?.confirm?.title).toBe(
        "Dieses verschlüsselte Gerät widerrufen?",
      );
      expect(host.value<Topics["session"]>(session).state.words.signOut).toBe("Abmelden");
      expect(host.value<Topics["machine"]>(machine).state.missing.title).toBe(
        "Rechner nicht gefunden",
      );
      expect(host.value<Topics["security"]>(security).state.machineTitle).toBe("Rechner");
      expect(host.value<Topics["verification"]>(verify).state.words.noCamera).toContain("Kamera");
    });
    expect(JSON.stringify(read())).not.toContain("example input");
    await i18n.select(resolveLocaleSelection("en", []));
    await vi.waitFor(() => expect(read().prompt?.notice).toBe("The two entries do not match."));
  } finally {
    host.dispose();
    hostedHubStore.setState(priorHub, true);
    hostedAccountStore.setState(priorAccount, true);
  }
});
