import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import {
  HUB_APP_OPERATIONS,
  type HubAppCallAccess,
  type HubAppOperation,
  type HubAppRequest,
  type HubAppThreadsListResult,
} from "@ryco/contracts/hub-app-calls";
import type { HubAppPermission } from "@ryco/contracts/hub-apps";

import { createHubAppsHarness, type HubAppsHarness } from "./hubApps.fixtures.ts";

let node: HubAppsHarness;
beforeAll(async () => {
  // On, so what is refused is refused for the app's access.
  node = await createHubAppsHarness({
    settings: { hubApps: { enabled: true, commands: "run" } },
  });
  await node.addProject("open", "Open", { repository: false });
  await node.addProject("private", "Private", { repository: false });
  await node.addThread("open-thread", "open");
  await node.addThread("private-thread", "private", { title: "Secret plans" });
});
afterAll(() => node.dispose());

/** A valid input of every operation, aimed at one project and thread. */
const inputs = (project: string, threadId: string): Record<HubAppOperation, unknown> => ({
  "projects.list": {},
  "models.list": {},
  "threads.list": { project },
  "threads.read": { threadId },
  "threads.search": { query: "work", project },
  "threads.wait": { threadIds: [threadId], timeoutSeconds: 0 },
  "threads.changes": { threadId },
  "events.wait": { watches: [{ watchId: "w", threadIds: [threadId] }], timeoutSeconds: 0 },
  "threads.start": { requestId: "r-start", project, prompt: "Go" },
  "threads.send": { requestId: "r-send", threadId, message: "Go" },
  "threads.stop": { requestId: "r-stop", threadId },
  "threads.update": { requestId: "r-update", threadId, title: "New" },
  "threads.queue.clear": { requestId: "r-clear", threadId },
  "commands.run": { requestId: "r-run", threadId, command: "true", timeoutSeconds: 0 },
  "commands.read": { requestId: "r-never" },
  "commands.stop": { requestId: "r-never" },
  "projects.create": { requestId: "r-create", path: "/nowhere" },
  "projects.update": { requestId: "r-project", project, title: "New" },
  "requests.read": { requestId: "r-none" },
});
const operations = Object.keys(HUB_APP_OPERATIONS) as ReadonlyArray<HubAppOperation>;

describe("handleHubAppCall", () => {
  it("allows each operation with its permission and refuses it without", async () => {
    for (const operation of operations) {
      const needed: ReadonlyArray<HubAppPermission> = HUB_APP_OPERATIONS[operation];
      const others = Object.values(HUB_APP_OPERATIONS)
        .flat()
        .filter((permission) => !needed.includes(permission));
      const [code] = await node.refused(operation, inputs("open", "open-thread")[operation], {
        access: { permissions: [...new Set(others)] },
      });
      expect(code, operation).toBe("refused");
    }
  });

  it("lets a viewer's app read and nothing else", async () => {
    const access: Partial<HubAppCallAccess> = { role: "viewer" };
    for (const operation of operations) {
      const outcome = await node.call(operation, inputs("open", "open-thread")[operation], {
        access,
      });
      const writes = HUB_APP_OPERATIONS[operation].every((one) => one.endsWith(":write"));
      expect(outcome.kind === "error" && outcome.code === "refused", operation).toBe(writes);
    }
  });

  it("answers for a project outside the app's access exactly as for a missing one", async () => {
    const access: Partial<HubAppCallAccess> = { projectIds: ["open"] };
    const elsewhere = inputs("Private", "private-thread");
    const missing = inputs("Missing", "missing-thread");
    for (const operation of [
      "threads.list",
      "threads.read",
      "threads.search",
      "threads.wait",
      "threads.changes",
      "threads.start",
      "threads.send",
      "threads.stop",
      "threads.update",
      "threads.queue.clear",
      "projects.update",
    ] as const) {
      const [code, message] = await node.refused(operation, elsewhere[operation], { access });
      const [otherCode, otherMessage] = await node.refused(operation, missing[operation], {
        access,
      });
      expect(code, operation).toBe("not-found");
      expect(otherCode, operation).toBe("not-found");
      expect(message.replaceAll("Private", "Missing"), operation).toBe(otherMessage);
    }
    const everything = JSON.stringify([
      await node.ok("projects.list", {}, { access }),
      await node.ok("threads.list", {}, { access }),
      await node.ok("threads.search", { query: "work" }, { access }),
    ]);
    expect(everything).not.toContain("private");
    expect(everything).not.toContain("Secret plans");
  });

  it("answers off while connected apps are off here, before anything else", async () => {
    await node.run(node.settings.updateSettings({ hubApps: { enabled: false } }));
    for (const operation of ["projects.list", "threads.fly"]) {
      expect(await node.refused(operation, {})).toEqual([
        "off",
        expect.stringContaining("Settings → Connected apps"),
      ]);
    }
    // Agent Control being on does not let an app in.
    await node.run(node.settings.updateSettings({ agentControl: { enabled: true } }));
    expect((await node.refused("projects.list", {}))[0]).toBe("off");
    await node.run(
      node.settings.updateSettings({
        agentControl: { enabled: false },
        hubApps: { enabled: true },
      }),
    );
  });

  it("tells a blocked app that this device blocked it, until the owner forgets it", async () => {
    const from = { connectionId: `hac_${"z".repeat(22)}`, name: "Cursor" };
    await node.ok("projects.list", {}, from);
    const app = (await node.run(node.integrations.list())).integrations.find(
      ({ integration }) => integration.displayName === "Cursor",
    )!;
    await node.run(node.integrations.revoke(app.integration.integrationId));
    expect(await node.refused("projects.list", {}, from)).toEqual([
      "off",
      expect.stringContaining("blocked this app on this device"),
    ]);
    await node.run(node.integrations.delete(app.integration.integrationId));
    await node.ok("projects.list", {}, from);
  });

  it("names an operation it does not know and an input that does not fit", async () => {
    expect((await node.refused("threads.fly", {}))[0]).toBe("unsupported");
    expect((await node.refused("toString", {}))[0]).toBe("unsupported");
    const [code, message] = await node.refused("threads.read", { threadId: 7 });
    expect(code).toBe("invalid");
    expect(message).toContain("threads.read");
    expect(message).toContain("threadId");
  });

  it("limits how often an app asks", async () => {
    const from = { connectionId: `hac_${"l".repeat(22)}` };
    for (let index = 0; index < 120; index += 1) await node.ok("models.list", {}, from);
    expect((await node.refused("models.list", {}, from))[0]).toBe("rate-limited");
    await node.ok("models.list", {});
  });

  it("gives agents running in Ryco nothing", async () => {
    // Everything above ran with Agent Control off.
    const settings = await node.run(node.settings.getSettings);
    expect(settings.agentControl.enabled).toBe(false);
    const { threads } = await node.ok<HubAppThreadsListResult>("threads.list", {});
    expect(threads.length).toBeGreaterThan(0);
    const { state } = await node.ok<HubAppRequest>("threads.start", {
      requestId: "last",
      project: "open",
      prompt: "Go",
    });
    expect(state).toBe("done");
  });
});
