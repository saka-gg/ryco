import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import type { navigationContract } from "../navigation/contract.ts";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import { startFakeHost } from "../../../test/support/fakeHost.ts";
import { startFakeMachine, type FakeMachine } from "../../../test/support/fakeMachine.ts";
import type { connectionContract } from "./contract.ts";

type Topics = (typeof connectionContract)["topics"];
type NavigationTopics = (typeof navigationContract)["topics"];

const REGISTRY = "ryco.savedEnvironments.registry";
/** Where the saved machine was reached before. Nothing listens on port 9. */
const OLD_ADDRESS = "http://127.0.0.1:9/";

let host: ReturnType<typeof startFakeHost>;
let machine: FakeMachine;

function start(saved: ReadonlyArray<{ id: string; label: string; address: string }> = []) {
  host = startFakeHost({
    storage: new Map([
      [
        REGISTRY,
        JSON.stringify(
          saved.map(({ id, label, address }) => ({
            environmentId: id,
            label,
            httpBaseUrl: address,
            wsBaseUrl: address.replace("http", "ws"),
            createdAt: "2026-01-01T00:00:00.000Z",
            lastConnectedAt: null,
          })),
        ),
      ],
    ]),
    secrets: new Map(saved.map(({ id }) => [id, "old-bearer"])),
  });
  const pairing = host.subscribe("connection.pairing", { repairEnvironmentId: null });
  const machines = host.subscribe("connection.machines", {});
  return {
    state: () => host.value<Topics["pairing"]>(pairing).state,
    rows: () => host.value<Topics["machines"]>(machines).lists.rows,
    prompt: async (step: Topics["pairing"]["state"]["Type"]["step"]) =>
      eventually(() => {
        const { state } = host.value<Topics["pairing"]>(pairing);
        expect(state.step).toBe(step);
        return state.prompt!;
      }),
    savedAddress: (id: string) =>
      (
        JSON.parse(host.storage.get(REGISTRY)!) as {
          environmentId: string;
          httpBaseUrl: string;
        }[]
      ).find((record) => record.environmentId === id)?.httpBaseUrl,
  };
}

const review = (link: string, source: "opened" | "scanned" = "opened") =>
  host.run("connection.reviewPairing", { link, source });
const confirm = (promptId: string) => host.run("connection.confirmPairing", { promptId });
const pair = (link: string) => host.run("connection.pair", { link, label: "" });

beforeEach(async () => {
  machine = await startFakeMachine({ environmentId: "environment-1", label: "Studio" });
});
afterEach(async () => {
  host.dispose();
  await machine.stop();
});

describe("a link that was typed", () => {
  it("says so in the form when it is none", async () => {
    const app = start();
    expect((await pair("hello")).error?.code).toBe("invalid-link");
    await eventually(() =>
      expect(app.state()).toMatchObject({
        step: "failed",
        prompt: null,
        error: expect.stringContaining("not a pairing link"),
      }),
    );
    expect(machine.requests).toEqual([]);
  });
});

describe("a link that was opened or scanned", () => {
  it("contacts nothing before the person confirmed the host", async () => {
    const app = start();
    await review(machine.link("ABC"));
    const prompt = await app.prompt("confirm");
    expect(prompt).toMatchObject({ host: machine.host, address: `http://${machine.host}` });
    expect(machine.requests).toEqual([]);

    const { value } = await confirm(prompt.id);
    expect(value).toEqual({ environmentId: "environment-1", label: "Studio" });
    expect(machine.tokens).toEqual(["ABC"]);
    expect(host.secrets.get("environment-1")).toBe("bearer-environment-1");
    await eventually(() => expect(app.rows()).toMatchObject([{ label: "Studio" }]));
    expect(app.state().step).toBe("idle");
  });

  it("pairs a scanned code the same way", async () => {
    const app = start();
    await review(`ryco://pair?pairingUrl=${encodeURIComponent(machine.link("ABC"))}`, "scanned");
    const prompt = await app.prompt("confirm");
    expect(prompt.detail).toContain("scanned code");
    expect(machine.requests).toEqual([]);
    expect((await confirm(prompt.id)).value).toBeDefined();
  });

  it("leaves nothing behind when it is cancelled", async () => {
    const app = start();
    await review(machine.link("ABC"));
    const prompt = await app.prompt("confirm");
    await host.run("connection.cancelPairing", { promptId: prompt.id });
    await app.prompt("idle");
    expect((await confirm(prompt.id)).error?.code).toBe("closed");
    expect(machine.requests).toEqual([]);
    expect(host.secrets.size).toBe(0);
  });

  it("does not take the answer to one link for another", async () => {
    const app = start();
    await review("http://10.0.0.1:1/pair#token=FIRST");
    const first = await app.prompt("confirm");
    await review(machine.link("ABC"));
    await eventually(() => expect(app.state().prompt?.host).toBe(machine.host));
    expect((await confirm(first.id)).error?.code).toBe("closed");
    expect(machine.requests).toEqual([]);
    expect(app.state().step).toBe("confirm");
  });

  it("does not replace a pairing under way", async () => {
    const app = start();
    let describe = () => undefined as void;
    machine.beforeDescribe = () => new Promise((resolve) => (describe = resolve));
    const paired = pair(machine.link("ABC"));
    await eventually(() => expect(machine.requests).toHaveLength(1));
    await review("http://10.0.0.1:1/pair#token=OTHER");
    await eventually(() => expect(app.state().notice).toContain("Another pairing"));
    expect(app.state()).toMatchObject({ step: "connecting", prompt: { host: machine.host } });
    describe();
    expect((await paired).value).toBeDefined();
  });

  it("says when a link or code is no pairing link", async () => {
    const app = start();
    await review("https://example.com", "scanned");
    await eventually(() => expect(app.state()).toMatchObject({ step: "failed", prompt: null }));
    expect(app.state().error).toContain("not a pairing link");
    await host.run("connection.cancelPairing", { promptId: null });
    await app.prompt("idle");
  });
});

describe("a machine that is saved already", () => {
  const SAVED = { id: "environment-1", label: "My Studio", address: OLD_ADDRESS };

  it.each(["opened", "typed"])(
    "keeps its address until the change is confirmed (%s)",
    async (source) => {
      const app = start([SAVED]);
      if (source === "typed") {
        expect((await pair(machine.link("ABC"))).error?.code).toBe("needs-confirmation");
      } else {
        await review(machine.link("ABC"));
        const first = await app.prompt("confirm");
        expect((await confirm(first.id)).error?.code).toBe("needs-confirmation");
        // The button of the first question does not answer the second one.
        expect((await confirm(first.id)).error?.code).toBe("closed");
      }
      const prompt = await app.prompt("confirm-address");
      expect(prompt).toMatchObject({
        title: "Change the address of My Studio?",
        address: `http://${machine.host}`,
        previousAddress: "http://127.0.0.1:9",
      });
      // It was asked who it is, and not given the token.
      expect(machine.tokens).toEqual([]);
      expect(app.savedAddress("environment-1")).toBe(OLD_ADDRESS);
      expect(host.secrets.get("environment-1")).toBe("old-bearer");

      expect((await confirm(prompt.id)).value).toEqual({
        environmentId: "environment-1",
        label: "My Studio",
      });
      expect(app.savedAddress("environment-1")).toBe(machine.httpBaseUrl);
      expect(host.secrets.get("environment-1")).toBe("bearer-environment-1");
    },
  );

  it("stays as it was when the change is cancelled", async () => {
    const app = start([SAVED]);
    await pair(machine.link("ABC"));
    const prompt = await app.prompt("confirm-address");
    await host.run("connection.cancelPairing", { promptId: prompt.id });
    await app.prompt("idle");
    expect(machine.tokens).toEqual([]);
    expect(app.savedAddress("environment-1")).toBe(OLD_ADDRESS);
    expect(host.secrets.get("environment-1")).toBe("old-bearer");
  });

  it("asks again when the address then claims to be another machine", async () => {
    const app = start([
      SAVED,
      { id: "environment-2", label: "Laptop", address: "http://127.0.0.1:10/" },
    ]);
    await pair(machine.link("ABC"));
    const first = await app.prompt("confirm-address");
    machine.environmentId = "environment-2";
    expect((await confirm(first.id)).error?.code).toBe("needs-confirmation");
    await eventually(() => expect(app.state().prompt?.title).toBe("Change the address of Laptop?"));
    expect(machine.tokens).toEqual([]);
    expect(app.savedAddress("environment-2")).toBe("http://127.0.0.1:10/");
  });

  it("cannot be taken for a new one when the saved machines were not read", async () => {
    const app = start([SAVED]);
    host.unreadable.add(REGISTRY);
    await review(machine.link("ABC"));
    const prompt = await app.prompt("confirm");
    const { error } = await confirm(prompt.id);
    expect(error).toMatchObject({ code: "failed" });
    expect(error?.message).toContain("could not read its saved machines");
    expect(machine.requests).toEqual([]);
    expect(app.savedAddress("environment-1")).toBe(OLD_ADDRESS);

    // Readable again: now the question comes.
    host.unreadable.clear();
    const retry = await app.prompt("failed");
    expect((await confirm(retry.id)).error?.code).toBe("needs-confirmation");
    expect((await app.prompt("confirm-address")).previousAddress).toBe("http://127.0.0.1:9");
    expect(machine.tokens).toEqual([]);
  });

  it("is paired again at the same address, and the question says so", async () => {
    const app = start([{ ...SAVED, address: machine.httpBaseUrl }]);
    await review(machine.link("ABC"));
    const prompt = await app.prompt("confirm");
    expect(prompt.detail).toContain("My Studio");
    expect((await confirm(prompt.id)).value).toMatchObject({ label: "My Studio" });
    expect(host.secrets.get("environment-1")).toBe("bearer-environment-1");
  });
});

describe("a pairing that fails", () => {
  it("says that a token is used up, and shows no token", async () => {
    const app = start();
    machine.refuses = true;
    const typed = await pair(machine.link("SECRET-TOKEN"));
    expect(typed.error).toMatchObject({ code: "refused" });
    expect(typed.error?.message).toContain("expired or was already used");
    await eventually(() => expect(app.state()).toMatchObject({ step: "failed", prompt: null }));

    await review(machine.link("SECRET-TOKEN"));
    await confirm((await app.prompt("confirm")).id);
    const failed = await app.prompt("failed");
    expect(failed.host).toBe(machine.host);
    expect(host.secrets.size).toBe(0);
    // A second try from the same screen.
    machine.refuses = false;
    expect((await confirm(failed.id)).value).toBeDefined();
    expect(JSON.stringify(host.received)).not.toContain("SECRET-TOKEN");
  });

  it("tells an address that is no machine from one that does not answer", async () => {
    start();
    machine.environmentId = "";
    expect((await pair(machine.link("ABC"))).error?.code).toBe("not-a-machine");
    expect(machine.tokens).toEqual([]);
    const { error } = await pair("http://127.0.0.1:9/pair#token=ABC");
    expect(error).toMatchObject({ code: "unreachable" });
    expect(error?.message).toContain("127.0.0.1:9");
  });

  it("stops before the token is sent when it is cancelled", async () => {
    const app = start();
    let describe = () => undefined as void;
    machine.beforeDescribe = () => new Promise((resolve) => (describe = resolve));
    const paired = pair(machine.link("ABC"));
    const prompt = await app.prompt("connecting");
    await eventually(() => expect(machine.requests).toHaveLength(1));
    await host.run("connection.cancelPairing", { promptId: prompt.id });
    await app.prompt("idle");
    describe();
    expect((await paired).error?.code).toBe("closed");
    expect(machine.tokens).toEqual([]);
    expect(host.secrets.size).toBe(0);
  });

  it("confirms a pasted link that names another machine than its own", async () => {
    const app = start();
    const link = `https://studio.example/pair?host=${encodeURIComponent(machine.httpBaseUrl)}#token=ABC`;
    expect((await pair(link)).error?.code).toBe("needs-confirmation");
    const prompt = await app.prompt("confirm");
    expect(prompt.host).toBe(machine.host);
    expect(machine.requests).toEqual([]);
    expect((await confirm(prompt.id)).value).toBeDefined();
  });
});

describe("the saved machines", () => {
  const SAVED = { id: "environment-1", label: "Studio", address: OLD_ADDRESS };
  const page = (id: number) => host.value<Topics["machine"]>(id).state.page;

  it("prefills the form with a machine's own saved address", async () => {
    const app = start([SAVED]);
    await eventually(() => expect(app.rows()).toHaveLength(1));
    const repair = host.subscribe("connection.pairing", { repairEnvironmentId: "environment-1" });
    expect(host.value<Topics["pairing"]>(repair).state).toMatchObject({
      initialMethod: "lan",
      initialHost: "http://127.0.0.1:9",
      intro: expect.stringContaining("Studio no longer accepts"),
    });
  });

  it("shows, renames, switches off and forgets one", async () => {
    const app = start([SAVED]);
    await eventually(() =>
      expect(app.rows()).toMatchObject([{ label: "Studio", detailRest: " · LAN · 127.0.0.1:9" }]),
    );
    const topic = host.subscribe("connection.machine", { environmentId: "environment-1" });
    expect(page(topic)?.actions.map((action) => action.id)).toHaveLength(4);
    expect(page(topic)?.forget?.title).toBe("Forget Studio?");

    const rename = (label: string) =>
      host.run("connection.rename", { environmentId: "environment-1", label });
    expect((await rename("  ")).error?.code).toBe("not-allowed");
    await rename(" Desk ");
    await eventually(() => expect(page(topic)?.label).toBe("Desk"));

    const run = (action: string) =>
      host.run("connection.runMachineAction", { environmentId: "environment-1", action });
    expect((await run("switch-on")).error?.code).toBe("not-allowed");
    expect((await run("switch-off")).error).toBeUndefined();
    await eventually(() =>
      expect(page(topic)).toMatchObject({
        dimmed: true,
        actions: [{ id: "switch-on" }, {}, {}, {}],
      }),
    );
    expect((await run("disconnect")).error?.code).toBe("not-allowed");

    await host.run("connection.remove", { environmentId: "environment-1" });
    await eventually(() => expect(page(topic)).toBeNull());
    expect(app.rows()).toEqual([]);
    expect(host.secrets.size).toBe(0);
  });

  it("explains why access cannot be managed", async () => {
    const app = start([SAVED]);
    await eventually(() => expect(app.rows()).toHaveLength(1));
    await host.run("connection.runMachineAction", {
      environmentId: "environment-1",
      action: "switch-off",
    });
    const access = host.subscribe("connection.access", { environmentId: "environment-1" });
    expect(host.value<Topics["access"]>(access).state).toMatchObject({
      title: "Studio",
      unavailable: { title: "Switched off" },
    });
    const made = await host.run("connection.createDeviceCode", {
      environmentId: "environment-9",
      label: "",
    });
    expect(made.error?.code).toBe("failed");
  });
});

describe("interface language", () => {
  it("relabels open screens without changing the pending pairing or contacting its host", async () => {
    const app = start();
    const navigation = host.subscribe("navigation.texts", {});
    const controls = host.subscribe("connection.texts", {});
    const nav = () => host.value<NavigationTopics["texts"]>(navigation).state;
    const words = () => host.value<Topics["texts"]>(controls).state;
    await review(machine.link("ABC"), "scanned");
    const prompt = await app.prompt("confirm");
    expect(nav().tabs.Usage).toBe("Usage");
    expect(words().scan).toBe("Scan QR code");
    const previous = i18n.getSnapshot().selection;
    try {
      await i18n.select(resolveLocaleSelection("de", ["de-DE"]));
      await eventually(() => {
        expect(nav().controls).toMatchObject({
          clear: "Text löschen",
          allMachines: "Alle Rechner",
          done: "Fertig",
        });
        expect(nav().tabs).toEqual({
          Chats: "Chats",
          Tasks: "Aufgaben",
          PullRequests: "Pull Requests",
          Usage: "Nutzung",
          Settings: "Einstellungen",
        });
        expect(nav().routes.SettingsOpenSourceLicenses).toBe("Open-Source-Lizenzen");
        expect(nav().routes.Connections).toBe("Rechner");
        expect(nav().retry).toBe("Erneut versuchen");
        expect(words().scan).toBe("QR-Code scannen");
        expect(app.state().methods[0]?.title).toBe("Kopplungs-URL");
        expect(app.state().prompt).toMatchObject({
          id: prompt.id,
          host: prompt.host,
          address: prompt.address,
          title: "Mit diesem Rechner koppeln?",
          detail: expect.stringContaining("gescannte Code"),
          confirmLabel: "Koppeln",
        });
      });
      expect(machine.requests).toEqual([]);
      await host.run("connection.cancelPairing", { promptId: prompt.id });
      expect((await pair("hello")).error).toMatchObject({
        code: "invalid-link",
        message: expect.stringContaining("kein Kopplungslink"),
      });
      expect(machine.requests).toEqual([]);
    } finally {
      await i18n.select(previous);
    }
  });

  it("keeps actions, tone and the access decision when a saved machine changes language", async () => {
    const app = start([{ id: "environment-1", label: "Studio", address: OLD_ADDRESS }]);
    await eventually(() => expect(app.rows()).toHaveLength(1));
    const ref = { environmentId: "environment-1" };
    await host.run("connection.runMachineAction", { ...ref, action: "switch-off" });
    const machinePage = host.subscribe("connection.machine", ref);
    const access = host.subscribe("connection.access", ref);
    const page = () => host.value<Topics["machine"]>(machinePage).state.page;
    await eventually(() => expect(page()?.dimmed).toBe(true));
    const actions = page()?.actions.map(({ id, enabled }) => ({ id, enabled }));
    const previous = i18n.getSnapshot().selection;
    try {
      await i18n.select(resolveLocaleSelection("de", []));
      await eventually(() => {
        expect(page()?.forget?.title).toBe("Studio vergessen?");
        expect(page()?.actions.map(({ id, enabled }) => ({ id, enabled }))).toEqual(actions);
        expect(page()?.actions[0]?.accessibilityLabel).toBe("Studio einschalten");
        expect(app.rows()[0]).toMatchObject({ tone: "offline", status: "Ausgeschaltet" });
        expect(host.value<Topics["access"]>(access).state.unavailable).toMatchObject({
          title: "Ausgeschaltet",
          detail: expect.stringContaining("Studio"),
        });
      });
    } finally {
      await i18n.select(previous);
    }
  });
});
