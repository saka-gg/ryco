/**
 * What a person can read afterwards about connected apps: who did what in the chat itself, and the
 * server log (`agentControl/integrationRecorder.ts`, `agentControl/integrationLog.ts`).
 */
import type {
  HubAppEventsWaitResult,
  HubAppRequest,
  HubAppWatchAnswer,
} from "@ryco/contracts/hub-app-calls";
import { HUB_APP_OPERATIONS } from "@ryco/contracts/hub-app-calls";
import { INTEGRATION_ACTION_ACTIVITY_KIND } from "@ryco/contracts/orchestration";
import { activityIntegrationOf, messageIntegrationOf } from "@ryco/shared/messageIntegration";
import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { runIntegrationRecorder } from "../agentControl/integrationRecorder.ts";
import { CONNECTION_ID, createHubAppsHarness, type HubAppsHarness } from "./hubApps.fixtures.ts";

const CANARY = "canary-7f3e";
type Line = readonly [level: string, message: unknown, fields: unknown];

let node: HubAppsHarness;
const logs: Array<Line> = [];
let requests = 0;
const requestId = () => `record-${(requests += 1)}`;

beforeAll(async () => {
  node = await createHubAppsHarness({ logs });
  await node.addProject("ryco", "Ryco");
  await node.run(
    Effect.gen(function* () {
      yield* Effect.forkDetach(
        Effect.scoped(
          runIntegrationRecorder({
            proposalEvents: node.proposalEvents,
            repository: node.integrationRows,
            integrations: node.integrations,
            settings: node.settings,
            engine: node.engine,
          }),
        ),
      );
      yield* Effect.yieldNow;
    }),
  );
});
afterAll(() => node.dispose());
beforeEach(() => {
  logs.length = 0;
});

const lines = (message: string) => logs.filter(([, text]) => text === message);
const brand = { brand: "chatgpt" } as const;

describe("in the chat", () => {
  it("names the app that started a thread, and the one that sent a message into it", async () => {
    const started = await node.ok<HubAppRequest>(
      "threads.start",
      { requestId: requestId(), project: "ryco", prompt: "Fix the login" },
      { name: "ChatGPT: work", ...brand },
    );
    const threadId = started.thread!.threadId;
    const [first] = await node.events(threadId, "thread.message-sent");
    expect(messageIntegrationOf(first!.messageId as string)).toEqual({
      via: "app",
      name: "ChatGPT: work",
      brand: "chatgpt",
      action: "started",
    });

    await node.ok("threads.send", { requestId: requestId(), threadId, message: "And a test" });
    const rows = await node.run(
      node.sql<{ readonly payload: string }>`
        SELECT payload_json AS payload FROM orchestration_events
        WHERE stream_id = ${threadId} AND payload_json LIKE '%send-message%'`,
    );
    const [id] = /message-agent-control-[^"]*-send-message/u.exec(rows[0]!.payload)!;
    expect(messageIntegrationOf(id)).toEqual({
      via: "app",
      name: "ChatGPT",
      brand: null,
      action: "sent",
    });
  });

  it("notes what an app did without a message, once", async () => {
    const threadId = await node.addThread("noted", "ryco", { title: "Old name" });
    await node.setSession(threadId, "ready");
    const rename = { requestId: requestId(), threadId, title: "Login fix" };
    await node.ok("threads.update", rename, brand);
    await node.ok("threads.update", rename, brand);
    await node.ok("threads.update", { requestId: requestId(), threadId, archived: true });

    const notes = await vi.waitFor(async () => {
      const activities = (await node.events(threadId, "thread.activity-appended")).map(
        ({ activity }) =>
          activity as {
            readonly kind: string;
            readonly summary: string;
            readonly payload: unknown;
          },
      );
      const found = activities.filter(({ kind }) => kind === INTEGRATION_ACTION_ACTIVITY_KIND);
      expect(found.length).toBeGreaterThanOrEqual(2);
      return found;
    });
    expect(notes.map(({ summary }) => summary)).toEqual([
      "ChatGPT renamed this thread to “Login fix”",
      "ChatGPT archived this thread",
    ]);
    expect(notes.map(activityIntegrationOf)).toEqual([
      { via: "app", name: "ChatGPT", brand: "chatgpt" },
      { via: "app", name: "ChatGPT", brand: null },
    ]);
  });

  it("notes the queued messages an app removed, and nothing when it removed none", async () => {
    const threadId = await node.addThread("emptied", "ryco");
    await node.setSession(threadId, "running", "turn-1");
    const clear = () => node.ok("threads.queue.clear", { requestId: requestId(), threadId });
    await node.ok("threads.send", { requestId: requestId(), threadId, message: "One" });
    await node.ok("threads.send", { requestId: requestId(), threadId, message: "Two" });
    await clear();
    await clear();
    // Neither does a stop that had nothing to stop.
    await node.setSession(threadId, "ready");
    await node.ok("threads.stop", { requestId: requestId(), threadId });
    const summaries = async () =>
      (await node.events(threadId, "thread.activity-appended")).map(
        ({ activity }) => (activity as { readonly summary: string }).summary,
      );
    await vi.waitFor(async () =>
      expect(await summaries()).toEqual(["ChatGPT removed 2 queued messages"]),
    );
    await node.ok("threads.update", { requestId: requestId(), threadId, title: "Last" });
    await vi.waitFor(async () =>
      expect(await summaries()).toEqual([
        "ChatGPT removed 2 queued messages",
        "ChatGPT renamed this thread to “Last”",
      ]),
    );
  });
});

describe("in the server log", () => {
  it("has a line for a request and for each step of the change it asked for", async () => {
    const threadId = await node.addThread("logged", "ryco");
    await node.setSession(threadId, "ready");
    logs.length = 0;
    await node.ok("threads.update", { requestId: requestId(), threadId, title: CANARY });
    const app = { via: "app", name: "ChatGPT", connectionId: CONNECTION_ID };
    expect(lines("integration.request")).toEqual([
      [
        "Info",
        "integration.request",
        {
          ...app,
          requestId: expect.stringMatching(/^hcl_/u),
          operation: "threads.update",
          outcome: "ok",
          durationMs: expect.any(Number),
          threadId,
        },
      ],
    ]);
    await vi.waitFor(() =>
      expect(lines("integration.change").at(-1)?.[2]).toMatchObject({ status: "completed" }),
    );
    expect(lines("integration.change")[0]).toEqual([
      "Info",
      "integration.change",
      {
        ...app,
        integrationId: expect.any(String),
        proposalId: expect.any(String),
        change: "updateThread",
        status: "approved",
        approval: "not-needed",
        threadId,
      },
    ]);
  });

  it("marks what was refused, and says why by its code", async () => {
    const threadId = await node.addThread("guarded", "ryco");
    logs.length = 0;
    await node.refused(
      "threads.send",
      { requestId: requestId(), threadId, message: CANARY },
      { access: { permissions: ["threads:read"] } },
    );
    expect(lines("integration.request")).toEqual([
      [
        "Warn",
        "integration.request",
        expect.objectContaining({ operation: "threads.send", outcome: "error", code: "refused" }),
      ],
    ]);
  });

  it("follows an app's access here: added, changed and blocked", async () => {
    const from = { connectionId: `hac_${"b".repeat(22)}`, name: "Claude" };
    await node.ok("projects.list", {}, from);
    await vi.waitFor(() => expect(lines("integration.added")).toHaveLength(1));
    const [[, , added]] = lines("integration.added") as [Line];
    expect(added).toMatchObject({ via: "app", ...from, projects: "all" });

    await node.ok("projects.list", {}, { ...from, access: { projectIds: ["ryco"] } });
    await vi.waitFor(() => expect(lines("integration.changed")).toHaveLength(1));
    expect(lines("integration.changed")[0]![2]).toMatchObject({ ...from, projects: "1" });

    await node.run(
      node.integrations.revoke((added as { readonly integrationId: never }).integrationId),
    );
    await vi.waitFor(() => expect(lines("integration.blocked")).toHaveLength(1));
    expect(lines("integration.blocked")[0]![0]).toBe("Warn");
  });

  it("says when connected apps are limited or switched off on this device", async () => {
    await node.run(node.settings.updateSettings({ hubApps: { approvals: "device" } }));
    await vi.waitFor(() => expect(lines("connected-apps.setting")).toHaveLength(1));
    expect(lines("connected-apps.setting")[0]![2]).toEqual({
      enabled: true,
      maxRuntimeMode: "full-access",
      approvals: "device",
      commands: "off",
    });
    await node.run(node.settings.updateSettings({ hubApps: { approvals: "none" } }));
    await vi.waitFor(() => expect(lines("connected-apps.setting")).toHaveLength(2));
  });

  it("has a line for a wait that told something, and none for one that did not", async () => {
    const threadId = await node.addThread("watched", "ryco");
    await node.setSession(threadId, "running", "turn-1");
    const wait = (cursor?: string) =>
      node.ok<HubAppEventsWaitResult>("events.wait", {
        watches: [{ watchId: "w", threadIds: [threadId], ...(cursor ? { cursor } : {}) }],
        timeoutSeconds: 0,
      });
    logs.length = 0;
    const [watch] = (await wait()).watches;
    expect(lines("integration.request")).toEqual([]);
    await node.setSession(threadId, "ready");
    await wait((watch as HubAppWatchAnswer).cursor);
    expect(lines("integration.request")).toHaveLength(1);
  });

  it("keeps what an app did, however long it watched since", async () => {
    const app = (await node.run(node.integrations.list())).integrations.find(
      ({ integration }) => integration.displayName === "ChatGPT",
    )!.integration.integrationId;
    const old = new Date(Date.now() - 120_000).toISOString();
    for (const tool of ["events.wait", "threads.start"]) {
      await node.run(
        node.integrationRows.insertAudit({
          auditId: `old-${tool}`,
          integrationId: app,
          tool,
          requestId: null,
          projectId: null,
          runtimeMode: null,
          environment: null,
          proposalId: null,
          operationId: null,
          threadId: null,
          outcome: "request-admitted",
          createdAt: old,
        }),
      );
    }
    const threadId = await node.addThread("watched-long", "ryco");
    await node.ok("events.wait", {
      watches: [{ watchId: "w", threadIds: [threadId] }],
      timeoutSeconds: 0,
    });
    const rows = await node.run(
      node.sql<{ readonly id: string }>`
        SELECT audit_id AS id FROM agent_control_external_audit WHERE audit_id LIKE 'old-%'`,
    );
    expect(rows.map(({ id }) => id)).toEqual(["old-threads.start"]);
  });

  it("never holds what an app wrote, whatever it asks for", async () => {
    const threadId = await node.addThread("private", "ryco", { title: CANARY, message: CANARY });
    await node.setSession(threadId, "ready");
    logs.length = 0;
    const content = {
      threadId,
      threadIds: [threadId, CANARY],
      timeoutSeconds: 0,
      project: CANARY,
      projectId: `a project called ${CANARY}`,
      query: CANARY,
      prompt: CANARY,
      message: CANARY,
      title: CANARY,
      path: `/tmp/${CANARY}`,
      model: CANARY,
    };
    for (const operation of [...Object.keys(HUB_APP_OPERATIONS), CANARY]) {
      await node.call(operation, { ...content, requestId: requestId() });
    }
    await node.ok("threads.start", { requestId: requestId(), project: "ryco", prompt: CANARY });
    await node.ok("threads.send", { requestId: requestId(), threadId, message: CANARY });
    await vi.waitFor(() =>
      expect(lines("integration.change").at(-1)?.[2]).toMatchObject({ status: "completed" }),
    );
    expect(lines("integration.request").length).toBe(Object.keys(HUB_APP_OPERATIONS).length + 3);
    expect(JSON.stringify(logs)).not.toContain(CANARY);
  });
});
