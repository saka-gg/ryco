import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_EXTERNAL_MCP_TOOLS,
  DEFAULT_SERVER_SETTINGS,
  AgentControlIntegrationId,
  AgentControlProposal,
  OrchestrationProjectShell,
  OrchestrationThreadShell,
  ProjectId,
  ServerProvider,
  type AgentControlCapability,
  type AgentControlExternalIntegration,
  type OrchestrationEvent,
} from "@ryco/contracts";
import { Effect, Option, PubSub, Schema, Stream } from "effect";
import { describe, expect, it, vi } from "vitest";

import type { CliProxyCachedHub } from "../../cliProxy/CliProxyService.ts";
import { AgentControlPlanValidationError } from "../Errors.ts";
import { computeAgentControlPlanDigest } from "../planDigest.ts";
import { workspacePlan } from "../workspaceLifecycle.testSupport.ts";
import { makeExternalMcpTools } from "./tools.ts";

const now = "2026-10-08T00:00:00.000Z";
const integrationId = AgentControlIntegrationId.make("integration-1");
const T = AGENT_CONTROL_EXTERNAL_MCP_TOOLS;
const C = AGENT_CONTROL_CAPABILITIES;

const threadShell = (id: string, projectId: string) =>
  Schema.decodeUnknownSync(OrchestrationThreadShell)({
    id,
    projectId,
    title: id,
    modelSelection: { instanceId: "codex", model: "test" },
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: `/worktrees/${id}`,
    latestTurn: null,
    createdAt: now,
    updatedAt: now,
    session: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
  });
const projectShell = (id: string, createdAt = now) =>
  Schema.decodeUnknownSync(OrchestrationProjectShell)({
    id,
    title: id,
    workspaceRoot: `/workspaces/${id}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt,
    updatedAt: createdAt,
  });

const allowedThread = threadShell("allowed-thread", "allowed");
const hiddenThread = threadShell("hidden-thread", "hidden");
const threads = [allowedThread, hiddenThread];
const projects = [projectShell("allowed"), projectShell("hidden")];
const page = { oldestCursor: null, newestCursor: null, hasMoreBefore: false };

const makeIntegration = (
  capabilities: ReadonlyArray<AgentControlCapability>,
  projectScope: AgentControlExternalIntegration["projectScope"] = {
    kind: "selected",
    projectIds: [projects[0]!.id],
  },
): AgentControlExternalIntegration => ({
  integrationId,
  displayName: "External",
  clientKind: "codex",
  projectScope,
  capabilities,
  rateLimitPerMinute: 60,
  activeTaskLimit: 1,
  activeTaskCount: 0,
  expiresAt: null,
  revokedAt: null,
  pairingState: "paired",
  pairingCodeExpiresAt: null,
  pairedAt: now,
  createdAt: now,
  updatedAt: now,
  lastUsedAt: null,
});

const DEFAULT_CAPABILITIES = [C.externalListProjects, C.externalCreateTask, C.externalReadTask];

const fixture = (
  capabilities: ReadonlyArray<AgentControlCapability>,
  options?: {
    readonly providers?: ReadonlyArray<ServerProvider>;
    readonly hubs?: ReadonlyArray<CliProxyCachedHub>;
    readonly projects?: ReadonlyArray<OrchestrationProjectShell>;
    readonly projectScope?: AgentControlExternalIntegration["projectScope"];
  },
) => {
  let current = makeIntegration(capabilities, options?.projectScope);
  const shellProjects = options?.projects ?? projects;
  const changes = Effect.runSync(PubSub.unbounded<AgentControlIntegrationId>());
  const domainEvents = Effect.runSync(PubSub.unbounded<OrchestrationEvent>());
  const integrations = {
    subscribeChanges: PubSub.subscribe(changes),
    authorizeTool: vi.fn((input: { readonly requiredCapability?: AgentControlCapability }) =>
      input.requiredCapability !== undefined &&
      !current.capabilities.includes(input.requiredCapability)
        ? Effect.fail(new Error("capability-denied"))
        : Effect.succeed(current),
    ),
    revalidate: vi.fn(() => Effect.sync(() => current)),
  };
  const byId = <A extends { readonly id: string }>(rows: ReadonlyArray<A>, id: string) =>
    Effect.succeed(Option.fromNullishOr(rows.find((row) => row.id === id)));
  const projections = {
    getShellSnapshot: vi.fn(() => Effect.succeed({ projects: shellProjects, threads })),
    getThreadShellById: vi.fn((id: string) => byId(threads, id)),
    getProjectShellById: vi.fn((id: string) => byId(shellProjects, id)),
    searchThreadMessages: vi.fn((input: { readonly projectId?: string }) =>
      Effect.succeed(
        threads
          .filter((thread) => input.projectId === undefined || thread.projectId === input.projectId)
          .map((thread) => ({
            threadId: thread.id,
            messageId: `${thread.id}-message`,
            snippet: "match",
            timestamp: now,
          })),
      ),
    ),
    getThreadWindow: vi.fn(({ threadId }: { readonly threadId: string }) =>
      Effect.succeed({
        thread: {
          ...threads.find((thread) => thread.id === threadId)!,
          messages: [],
          activities: [],
          proposedPlans: [],
          checkpoints: [],
        },
        history: { messages: page, activities: page, proposedPlans: page, checkpoints: page },
      }),
    ),
    getThreadHistoryPage: vi.fn(),
  };
  const proposal = (owner: string) =>
    Schema.decodeUnknownSync(AgentControlProposal)({
      proposalId: `proposal-${owner}`,
      requestId: `request-${owner}`,
      principal: {
        kind: "external-integration",
        integrationId: owner,
        label: "External",
        projectId: "allowed",
        runtimeMode: "approval-required",
        envMode: "worktree",
      },
      planVersion: 1,
      plan: {
        kind: "createThreads",
        entries: [
          {
            projectId: "allowed",
            title: "Fixture",
            prompt: "Fixture task",
            modelSelection: { instanceId: "codex", model: "fixture" },
            runtimeMode: "approval-required",
            envMode: "worktree",
          },
        ],
      },
      planDigest: "a".repeat(64),
      riskTags: [],
      promptSummary: null,
      status: "pending-user-approval",
      createdAt: now,
      updatedAt: now,
      expiresAt: now,
      decidedAt: null,
      result: null,
    });
  const getProposal = vi.fn((proposalId: string) =>
    Effect.succeed(
      Option.some(proposalId === "proposal-other" ? proposal("other") : proposal(integrationId)),
    ),
  );
  const validateExternalSubmission = vi.fn(
    (_input: { readonly plan: unknown }): Effect.Effect<unknown, AgentControlPlanValidationError> =>
      Effect.succeed({
        kind: "external-integration",
        integrationId,
        projectId: "allowed",
        runtimeMode: "approval-required",
        envMode: "worktree",
      }),
  );
  const submit = vi.fn((_input: Record<string, unknown>) =>
    Effect.succeed({ proposal: proposal(integrationId), replayed: false }),
  );
  const findByRequest = vi.fn(() => Effect.succeed(Option.none<AgentControlProposal>()));
  const readFile = vi.fn(() => Effect.succeed({ contents: "file" }));
  const getFullThreadDiff = vi.fn(() => Effect.succeed({ diff: "patch" }));
  const assertExistingPath = vi.fn(({ path }: { readonly path: string }) => Effect.succeed(path));
  const workspaces = {
    list: vi.fn(() => Effect.succeed({ workspaces: [], nextCursor: null })),
    read: vi.fn(),
    revalidate: vi.fn(),
  };
  const tools = makeExternalMcpTools({
    integrations: integrations as never,
    tasks: {} as never,
    projections: projections as never,
    domainEvents: {
      subscribeDomainEvents: Effect.map(PubSub.subscribe(domainEvents), Stream.fromSubscription),
    },
    getEnvironment: Effect.succeed({ label: "Build Mac", environmentId: "node-a" }),
    getSettings: Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, worktreeRoot: "/private/location" }),
    getProviders: Effect.succeed(options?.providers ?? []),
    ...(options?.hubs === undefined ? {} : { getCliProxyHubs: Effect.succeed(options.hubs) }),
    validator: { validateExternalSubmission } as never,
    proposals: { submit, getProposal, findByRequest } as never,
    proposalEvents: { subscribe: Effect.never } as never,
    workspaces: workspaces as never,
    files: { readFile } as never,
    diffs: { getFullThreadDiff } as never,
    workspaceAccess: { assertExistingPath } as never,
  });
  const call = (name: string, args: unknown) =>
    Effect.runPromise(tools.callTool(integrationId, name, args));
  return {
    tools,
    call,
    projections,
    integrations,
    getProposal,
    validateExternalSubmission,
    submit,
    findByRequest,
    proposal,
    readFile,
    getFullThreadDiff,
    workspaces,
    /** Changes the grant and publishes the change, as the integration service does. */
    revoke: (next: ReadonlyArray<AgentControlCapability>) => {
      current = makeIntegration(next);
      Effect.runSync(PubSub.publish(changes, integrationId));
    },
    /** Changes the grant without publishing (expiry, a disabled policy). */
    changeSilently: (next: ReadonlyArray<AgentControlCapability>) => {
      current = makeIntegration(next);
    },
    publishChange: (id: AgentControlIntegrationId) => Effect.runSync(PubSub.publish(changes, id)),
    integration: () => current,
  };
};

const text = (result: { readonly content: ReadonlyArray<{ readonly text: string }> }) =>
  result.content[0]?.text;

describe("external Agent Control read catalog", () => {
  it("identifies the machine and shares only non-secret defaults under a separate grant", async () => {
    const basic = fixture(DEFAULT_CAPABILITIES);
    expect((await basic.call(T.overview, {})).structuredContent).toMatchObject({
      machine: "Build Mac",
      environmentId: "node-a",
    });
    expect((await basic.call(T.settingsSummary, {})).isError).toBe(true);
    const reader = fixture([C.externalReadSettings]);
    expect(reader.tools.descriptorsFor(reader.integration()).map(({ name }) => name)).toEqual([
      T.overview,
      T.capabilities,
      T.settingsSummary,
    ]);
    const settings = await reader.call(T.settingsSummary, {});
    expect(settings.structuredContent).toEqual({
      redacted: true,
      responseStreamingMode: DEFAULT_SERVER_SETTINGS.responseStreamingMode,
      enableProviderUpdateChecks: DEFAULT_SERVER_SETTINGS.enableProviderUpdateChecks,
      automaticUpdates: DEFAULT_SERVER_SETTINGS.automaticUpdates,
      worktreeBranchChangeTypes: DEFAULT_SERVER_SETTINGS.worktreeBranchChangeTypes,
      worktreeDependencyReuse: DEFAULT_SERVER_SETTINGS.worktreeDependencyReuse,
      worktreeSubmodules: DEFAULT_SERVER_SETTINGS.worktreeSubmodules,
      runSetupScript: DEFAULT_SERVER_SETTINGS.runSetupScript,
    });
    expect(text(settings)).not.toContain("/private/location");
    expect((await reader.call(T.settingsSummary, { node: "other" })).isError).toBe(true);
  });

  it("binds a standalone checkout to the allowed project and only proposes once", async () => {
    const args = { requestId: "new-checkout", projectId: "allowed", branch: "feature/demo" };
    expect((await fixture([C.externalManageWorkspaces]).call(T.createWorktree, args)).isError).toBe(
      true,
    );
    const { call, tools, integration, submit, findByRequest, proposal } = fixture([
      C.externalCreateWorktree,
    ]);
    const names = tools.descriptorsFor(integration()).map(({ name }) => name);
    expect(names).toContain(T.createWorktree);
    expect(names).toContain(T.readControlRequest);
    expect(names).not.toContain(T.proposeWorkspace);
    expect(text(await call(T.createWorktree, { ...args, projectId: "hidden" }))).toBe(
      "Project not found.",
    );
    for (const extra of [
      { node: "other" },
      { workspaceRoot: "/other" },
      { runSetupScript: true },
    ]) {
      expect((await call(T.createWorktree, { ...args, ...extra })).isError).toBe(true);
    }
    expect(submit).not.toHaveBeenCalled();
    const plan = {
      kind: "createWorktree" as const,
      projectId: projects[0]!.id,
      workspaceRoot: projects[0]!.workspaceRoot,
      branch: args.branch,
      baseRef: "HEAD",
    };
    expect((await call(T.createWorktree, args)).structuredContent).toMatchObject({
      replayed: false,
    });
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({ plan, requestId: args.requestId }),
    );
    findByRequest.mockReturnValue(
      Effect.succeed(
        Option.some({
          ...proposal(integrationId),
          plan,
          planDigest: computeAgentControlPlanDigest(plan),
        }),
      ),
    );
    expect((await call(T.createWorktree, args)).structuredContent).toMatchObject({
      replayed: true,
    });
    expect((await call(T.createWorktree, { ...args, branch: "other" })).isError).toBe(true);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("lists each model's options, and says where a task's options come from", async () => {
    const provider = Schema.decodeUnknownSync(ServerProvider)({
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: now,
      models: [
        {
          slug: "swift",
          name: "Swift",
          isCustom: false,
          capabilities: {
            optionDescriptors: [
              {
                id: "reasoningEffort",
                label: "Reasoning",
                type: "select",
                options: [
                  { id: "low", label: "Low", isDefault: true },
                  { id: "high", label: "High" },
                ],
              },
              { id: "fastMode", label: "Fast", type: "boolean" },
              { id: "ultrafastMode", label: "Ultrafast", type: "boolean" },
            ],
          },
        },
        { slug: "plain", name: "Plain", isCustom: false, capabilities: null },
      ],
    });
    const { call, tools, integration } = fixture(DEFAULT_CAPABILITIES, { providers: [provider] });
    const capabilities = (await call(T.capabilities, {})).structuredContent as {
      readonly providerInstances: ReadonlyArray<{ readonly models: ReadonlyArray<unknown> }>;
    };
    expect(capabilities.providerInstances[0]!.models).toEqual([
      {
        slug: "swift",
        name: "Swift",
        options: ["reasoningEffort=low*|high", "fastMode", "ultrafastMode"],
      },
      { slug: "plain", name: "Plain" },
    ]);

    const createTask = tools
      .descriptorsFor(integration())
      .find(({ name }) => name === T.createTask)!;
    const options = (createTask.inputSchema.properties as Record<string, unknown>).options as {
      readonly description: string;
      readonly items: unknown;
    };
    expect(options.description).toContain("ryco_capabilities");
    expect(options.description).toContain("fastMode");
    expect(options.items).toEqual({
      type: "object",
      properties: {
        id: { type: "string" },
        value: { anyOf: [{ type: "string" }, { type: "boolean" }] },
      },
      required: ["id", "value"],
      additionalProperties: false,
    });
  });

  it("advertises to each tool only the parameters it reads", () => {
    const all = fixture(Object.values(C));
    const schemas = new Map(
      all.tools.descriptorsFor(all.integration()).map((tool) => [
        tool.name,
        tool.inputSchema as {
          readonly properties: Record<string, unknown>;
          readonly required?: ReadonlyArray<string>;
          readonly additionalProperties: boolean;
        },
      ]),
    );
    const expected: ReadonlyArray<readonly [string, ReadonlyArray<string>, ReadonlyArray<string>]> =
      [
        [T.listAutomations, ["projectId", "includeDisabled", "limit"], ["projectId"]],
        [T.readAutomation, ["automationId"], ["automationId"]],
        [T.listAutomationRuns, ["automationId", "limit"], ["automationId"]],
        ...[T.recentActivity, T.orchestrationEvents, T.providerRuntimeEvents].map(
          (name) =>
            [
              name,
              ["projectId", "threadId", "providerInstanceId", "since", "limit"],
              ["projectId", "providerInstanceId"],
            ] as const,
        ),
        [
          T.diagnosticsSummary,
          ["projectId", "providerInstanceId"],
          ["projectId", "providerInstanceId"],
        ],
        [
          T.proposeAutomationCancel,
          ["requestId", "automationId", "expectedRevision"],
          ["requestId", "automationId", "expectedRevision"],
        ],
      ];
    for (const [name, properties, required] of expected) {
      const schema = schemas.get(name)!;
      expect([name, Object.keys(schema.properties).toSorted()]).toEqual([
        name,
        properties.toSorted(),
      ]);
      expect([name, schema.required]).toEqual([name, required]);
      expect(schema.additionalProperties).toBe(false);
    }
    const create = schemas.get(T.proposeAutomationCreate)!;
    const update = schemas.get(T.proposeAutomationUpdate)!;
    // An update names the automation and its revision; a create cannot.
    expect(Object.keys(create.properties)).not.toContain("automationId");
    expect(Object.keys(create.properties)).not.toContain("expectedRevision");
    expect(update.required).toEqual(["requestId", "automationId", "expectedRevision"]);
    expect(create.required).toEqual([
      "requestId",
      "projectId",
      "providerInstanceId",
      "title",
      "prompt",
      "model",
      "options",
      "runtimeMode",
      "envMode",
      "schedule",
    ]);
    for (const schema of [create, update]) {
      expect(JSON.stringify(schema.properties.options)).toContain("fastMode");
      expect(JSON.stringify(schema.properties.schedule)).toContain("fixed-interval");
    }
    for (const schema of schemas.values()) expect(schema.properties).not.toHaveProperty("node");
  });

  it("advertises read tools only for their grants and never offers terminal inspection", () => {
    const base = fixture(DEFAULT_CAPABILITIES);
    const defaults = base.tools.descriptorsFor(base.integration()).map((tool) => tool.name);
    expect(defaults).toContain(T.readControlRequest);
    expect(defaults).not.toContain(T.listThreads);
    expect(defaults).not.toContain(T.readThreadFile);

    const reader = fixture([C.externalReadThreads]);
    const descriptors = reader.tools.descriptorsFor(reader.integration());
    const names = descriptors.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([T.listThreads, T.readThread, T.searchThreads, T.inspectThread]),
    );
    expect(names).not.toContain(T.readThreadDiff);
    expect(names).not.toContain(T.listWorkspaces);
    expect(names).not.toContain(T.readControlRequest);
    const inspect = descriptors.find((tool) => tool.name === T.inspectThread)!;
    expect(JSON.stringify(inspect.inputSchema)).not.toContain("terminals");
  });

  it("refuses ungranted reads before touching projections", async () => {
    const { call, projections } = fixture(DEFAULT_CAPABILITIES);
    const result = await call(T.readThread, { threadId: allowedThread.id });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe("External Agent Control request was refused.");
    expect(projections.getThreadShellById).not.toHaveBeenCalled();
  });

  it("lists only threads inside the project scope", async () => {
    const { call } = fixture([C.externalReadThreads]);
    const result = await call(T.listThreads, {});
    expect(result.structuredContent).toMatchObject({
      threads: [{ threadId: allowedThread.id }],
    });
    expect(JSON.stringify(result)).not.toContain(hiddenThread.id);
    const outside = await call(T.listThreads, { projectId: "hidden" });
    expect(text(outside)).toBe("Project not found.");
  });

  it("reports out-of-scope threads exactly like missing threads", async () => {
    const { call, projections } = fixture([C.externalReadThreads]);
    const hidden = await call(T.readThread, { threadId: hiddenThread.id });
    const missing = await call(T.readThread, { threadId: "missing" });
    expect(hidden).toEqual(missing);
    expect(text(hidden)).toBe("Thread not found.");
    expect(projections.getThreadWindow).not.toHaveBeenCalled();
    const allowed = await call(T.readThread, { threadId: allowedThread.id });
    expect(allowed.structuredContent).toMatchObject({ thread: { threadId: allowedThread.id } });
  });

  it("searches only allowed projects when no narrower target is given", async () => {
    const { call, projections } = fixture([C.externalReadThreads]);
    const result = await call(T.searchThreads, { query: "match" });
    expect(result.structuredContent).toEqual([
      expect.objectContaining({ threadId: allowedThread.id }),
    ]);
    expect(projections.searchThreadMessages.mock.calls.map(([input]) => input.projectId)).toEqual([
      "allowed",
    ]);
    expect(text(await call(T.searchThreads, { query: "match", threadId: hiddenThread.id }))).toBe(
      "Thread not found.",
    );
  });

  it("gates review inspection separately and rejects terminal output", async () => {
    const reader = fixture([C.externalReadThreads]);
    const args = { threadId: allowedThread.id };
    expect(text(await reader.call(T.inspectThread, { ...args, section: "terminals" }))).toBe(
      "Section unavailable.",
    );
    expect(text(await reader.call(T.inspectThread, { ...args, section: "review" }))).toBe(
      "Review access is not granted.",
    );
    expect(
      (await reader.call(T.inspectThread, { ...args, section: "info" })).structuredContent,
    ).toMatchObject({ threadId: allowedThread.id });
    const reviewer = fixture([C.externalReadThreads, C.externalReadReviews]);
    expect((await reviewer.call(T.inspectThread, { ...args, section: "review" })).isError).not.toBe(
      true,
    );
  });

  it("reads files only for allowed threads through workspace authorization", async () => {
    const { call, readFile } = fixture([C.externalReadFiles]);
    expect(
      text(await call(T.readThreadFile, { threadId: hiddenThread.id, relativePath: ".env" })),
    ).toBe("Thread not found.");
    expect(readFile).not.toHaveBeenCalled();
    await call(T.readThreadFile, { threadId: allowedThread.id, relativePath: "README.md" });
    expect(readFile).toHaveBeenCalledWith({
      cwd: allowedThread.worktreePath,
      relativePath: "README.md",
    });
  });

  it("reads workspaces without a caller thread and only in allowed projects", async () => {
    const { call, workspaces } = fixture([C.externalReadWorkspaces]);
    expect(text(await call(T.listWorkspaces, { projectId: "hidden" }))).toBe("Project not found.");
    expect(workspaces.list).not.toHaveBeenCalled();
    await call(T.listWorkspaces, { projectId: "allowed" });
    expect(workspaces.list).toHaveBeenCalledWith("allowed", null, undefined, undefined);
    const project = await call(T.readProject, { projectId: "allowed" });
    expect(project.structuredContent).toMatchObject({ projectId: "allowed", scripts: [] });
    expect(JSON.stringify(project)).not.toContain("/workspaces/");
  });

  it("reads review diffs only for allowed threads", async () => {
    const { call, getFullThreadDiff } = fixture([C.externalReadReviews]);
    expect(text(await call(T.readThreadDiff, { threadId: hiddenThread.id, toTurnCount: 1 }))).toBe(
      "Thread not found.",
    );
    expect(getFullThreadDiff).not.toHaveBeenCalled();
    const allowed = await call(T.readThreadDiff, { threadId: allowedThread.id, toTurnCount: 1 });
    expect(allowed.structuredContent).toEqual({ diff: "patch" });
  });

  it("refuses workspace reads outside the project scope", async () => {
    const { call, workspaces } = fixture([C.externalReadWorkspaces]);
    expect(text(await call(T.readWorkspace, { projectId: "hidden", workspaceId: "main" }))).toBe(
      "Project not found.",
    );
    expect(workspaces.read).not.toHaveBeenCalled();
  });

  it("returns control requests created by this integration only", async () => {
    const { call } = fixture(DEFAULT_CAPABILITIES);
    const own = await call(T.readControlRequest, { proposalId: `proposal-${integrationId}` });
    expect(own.structuredContent).toMatchObject({
      receipt: { proposalId: `proposal-${integrationId}`, status: "pending-user-approval" },
    });
    const other = await call(T.readControlRequest, { proposalId: "proposal-other" });
    expect(text(other)).toBe("Control request not found.");
  });

  it("ends a thread wait once the grant is revoked", async () => {
    const { call, revoke, projections, integrations } = fixture([C.externalReadThreads]);
    projections.getThreadShellById.mockImplementation(() =>
      Effect.succeed(Option.some({ ...allowedThread, backgroundLiveness: "working" })),
    );
    const pending = call(T.waitThreads, { threadIds: [allowedThread.id], timeoutMs: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const revalidations = integrations.revalidate.mock.calls.length;
    revoke(DEFAULT_CAPABILITIES);
    const result = await pending;
    expect(text(result)).toBe("Thread access was revoked.");
    // The change woke the wait: one more revalidation, no poll in between.
    expect(integrations.revalidate.mock.calls.length).toBe(revalidations + 1);
  });

  it("ignores another integration's changes during a thread wait", async () => {
    const { call, changeSilently, publishChange, projections, integrations } = fixture([
      C.externalReadThreads,
    ]);
    projections.getThreadShellById.mockImplementation(() =>
      Effect.succeed(Option.some({ ...allowedThread, backgroundLiveness: "working" })),
    );
    const pending = call(T.waitThreads, { threadIds: [allowedThread.id], timeoutMs: 300 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const revalidations = integrations.revalidate.mock.calls.length;
    changeSilently(DEFAULT_CAPABILITIES);
    publishChange(AgentControlIntegrationId.make("integration-other"));
    const result = await pending;
    // Only the final check at the deadline sees the narrowed grant.
    expect(text(result)).toBe("Thread access was revoked.");
    expect(integrations.revalidate.mock.calls.length).toBe(revalidations + 1);
  });

  it("reports hidden threads in a wait as not found without waiting", async () => {
    const { call } = fixture([C.externalReadThreads]);
    const result = await call(T.waitThreads, { threadIds: [hiddenThread.id], timeoutMs: 10_000 });
    expect(result.structuredContent).toMatchObject({
      timedOut: false,
      threads: [{ threadId: hiddenThread.id, error: [{ text: "Thread not found." }] }],
    });
  });

  it("advertises thread and workspace control only for their grants", () => {
    const threads = fixture([C.externalControlThreads]);
    const names = threads.tools.descriptorsFor(threads.integration()).map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        T.sendMessage,
        T.interruptThread,
        T.updateThread,
        T.readControlRequest,
      ]),
    );
    expect(names).not.toContain(T.proposeWorkspace);
    const workspaces = fixture([C.externalManageWorkspaces]);
    const workspaceNames = workspaces.tools
      .descriptorsFor(workspaces.integration())
      .map((tool) => tool.name);
    expect(workspaceNames).toEqual(expect.arrayContaining([T.planWorkspace, T.proposeWorkspace]));
    expect(workspaceNames).not.toContain(T.sendMessage);
  });

  it("offers automation proposals only with task authority", async () => {
    const proposalTools = [
      T.proposeAutomationCreate,
      T.proposeAutomationUpdate,
      T.proposeAutomationCancel,
    ];
    const manageOnly = fixture([C.externalManageAutomations, C.externalReadAutomations]);
    const manageNames = manageOnly.tools
      .descriptorsFor(manageOnly.integration())
      .map((tool) => tool.name);
    for (const tool of proposalTools) expect(manageNames).not.toContain(tool);
    expect(manageNames).toContain(T.listAutomations);

    const full = fixture([C.externalManageAutomations, C.externalCreateTask]);
    const fullNames = full.tools.descriptorsFor(full.integration()).map((tool) => tool.name);
    for (const tool of proposalTools) expect(fullNames).toContain(tool);

    const result = await manageOnly.call(T.proposeAutomationCancel, {
      requestId: "request-cancel",
      automationId: "automation-x",
      expectedRevision: 1,
    });
    expect(result.isError).toBe(true);
    expect(manageOnly.submit).not.toHaveBeenCalled();
  });

  it("submits thread control as an approval proposal with shared presentation", async () => {
    const { call, validateExternalSubmission, submit } = fixture([C.externalControlThreads]);
    const result = await call(T.sendMessage, {
      requestId: "send-1",
      threadId: allowedThread.id,
      text: "Continue.",
      delivery: "queue",
    });
    expect(result.structuredContent).toMatchObject({
      receipt: { proposalId: `proposal-${integrationId}` },
      replayed: false,
    });
    expect(validateExternalSubmission.mock.calls[0]![0].plan).toEqual({
      kind: "sendMessage",
      threadId: allowedThread.id,
      text: "Continue.",
      delivery: "queue",
    });
    expect(submit.mock.calls[0]![0]).toMatchObject({
      riskTags: ["starts-provider-turn"],
      promptSummary: `Send a message to thread ${allowedThread.id}`,
    });
    expect(submit.mock.calls[0]![0]).not.toHaveProperty("authorizeRoutine");
  });

  it("replays a thread control request by id without revalidating a changed target", async () => {
    const { call, findByRequest, validateExternalSubmission, proposal } = fixture([
      C.externalControlThreads,
    ]);
    const plan = { kind: "interruptThread" as const, threadId: allowedThread.id };
    findByRequest.mockReturnValue(
      Effect.succeed(
        Option.some({
          ...proposal(integrationId),
          planDigest: computeAgentControlPlanDigest(plan),
        }),
      ),
    );
    const replayed = await call(T.interruptThread, {
      requestId: "interrupt-1",
      threadId: allowedThread.id,
    });
    expect(replayed.structuredContent).toMatchObject({ replayed: true });
    expect(validateExternalSubmission).not.toHaveBeenCalled();
  });

  it("surfaces validation details and refuses ungranted control before validation", async () => {
    const refused = fixture([C.externalReadThreads]);
    const denied = await refused.call(T.interruptThread, {
      requestId: "interrupt-1",
      threadId: allowedThread.id,
    });
    expect(text(denied)).toBe("External Agent Control request was refused.");
    expect(refused.validateExternalSubmission).not.toHaveBeenCalled();

    const granted = fixture([C.externalControlThreads]);
    granted.validateExternalSubmission.mockReturnValueOnce(
      Effect.fail(
        new AgentControlPlanValidationError({
          reason: "thread-unavailable",
          detail: "Target thread is unavailable.",
        }),
      ),
    );
    const invalid = await granted.call(T.interruptThread, {
      requestId: "interrupt-2",
      threadId: hiddenThread.id,
    });
    expect(text(invalid)).toBe("Target thread is unavailable.");
    expect(granted.submit).not.toHaveBeenCalled();
  });

  it("plans workspace lifecycle without a caller thread and only in allowed projects", async () => {
    const { call, workspaces } = fixture([C.externalManageWorkspaces]);
    workspaces.read.mockReturnValue(
      Effect.succeed({ ...workspacePlan.expected, projectId: "allowed" }),
    );
    const args = {
      workspaceId: "workspace",
      action: "archive",
      checkoutMode: "record-only",
      sessions: "preserve",
      deleteBranch: false,
    };
    expect(text(await call(T.planWorkspace, { ...args, projectId: "hidden" }))).toBe(
      "Project not found.",
    );
    const planned = await call(T.planWorkspace, { ...args, projectId: "allowed" });
    expect(planned.structuredContent).toMatchObject({
      plan: { kind: "workspaceLifecycle", projectId: "allowed", action: "archive" },
      planDigest: expect.any(String),
    });
    expect(workspaces.read).toHaveBeenCalledWith("allowed", "workspace", null);
  });

  it("replays a workspace proposal by request id and rejects a changed plan", async () => {
    const plan = { ...workspacePlan, projectId: projects[0]!.id };
    const { call, findByRequest, submit, proposal } = fixture([C.externalManageWorkspaces]);
    findByRequest.mockReturnValue(
      Effect.succeed(
        Option.some({
          ...proposal(integrationId),
          planDigest: computeAgentControlPlanDigest(plan),
        }),
      ),
    );
    const replayed = await call(T.proposeWorkspace, { requestId: "workspace-1", plan });
    expect(replayed.structuredContent).toMatchObject({ replayed: true });
    expect(findByRequest).toHaveBeenCalledWith(
      { kind: "external-integration", integrationId },
      "workspace-1",
    );
    const changed = await call(T.proposeWorkspace, {
      requestId: "workspace-1",
      plan: { ...plan, deleteBranch: true },
    });
    expect(text(changed)).toBe("Request ID was already used with a different plan.");
    expect(submit).not.toHaveBeenCalled();
    expect(
      text(
        await call(T.proposeWorkspace, {
          requestId: "workspace-2",
          plan: { ...plan, projectId: "hidden" },
        }),
      ),
    ).toBe("Project not found.");
  });

  it("offers usage limits only with the diagnostics grant, node-wide and redacted", async () => {
    const limits = {
      limitId: "limit-account-123",
      observedAt: now,
      windows: [{ id: "primary", usedPercent: 60, windowDurationMins: 300 }],
    };
    const providers = [
      Schema.decodeUnknownSync(ServerProvider)({
        instanceId: "codex",
        driver: "codex",
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated", email: "person@example.com" },
        checkedAt: now,
        models: [],
        rateLimits: limits,
      }),
      Schema.decodeUnknownSync(ServerProvider)({
        instanceId: "claude-hub",
        driver: "claudeAgent",
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: now,
        models: [],
        rateLimits: limits,
      }),
    ];
    const hubs: ReadonlyArray<CliProxyCachedHub> = [
      {
        label: "Home hub",
        routedInstanceIds: [providers[1]!.instanceId],
        failed: false,
        listed: {
          fetchedAtMs: Date.parse(now),
          accounts: [
            {
              provider: "claude",
              disabled: false,
              quota: {
                status: "ok",
                checkedAt: now,
                windows: [{ id: "five_hour", usedPercent: 20 }],
              },
            },
          ],
        },
      },
    ];
    const without = fixture(DEFAULT_CAPABILITIES, { providers, hubs });
    expect(
      without.tools.descriptorsFor(without.integration()).map((tool) => tool.name),
    ).not.toContain(T.usageLimits);
    expect(text(await without.call(T.usageLimits, {}))).toBe(
      "External Agent Control request was refused.",
    );

    const reader = fixture([C.externalReadDiagnostics], { providers, hubs });
    expect(reader.tools.descriptorsFor(reader.integration()).map((tool) => tool.name)).toContain(
      T.usageLimits,
    );
    const result = await reader.call(T.usageLimits, {});
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      instances: [
        {
          instanceId: "codex",
          windows: [{ label: "5h", usedPercent: 60 }],
          observedAt: now,
        },
        { instanceId: "claude-hub", windows: [], observedAt: null },
      ],
      hubs: [
        {
          hubLabel: "Home hub",
          routedInstanceIds: ["claude-hub"],
          accounts: [{ label: "Account 1", provider: "claude", windows: [{ usedPercent: 20 }] }],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("person@example.com");
    expect(JSON.stringify(result)).not.toContain("limit-account-123");
    // Limits belong to no project, so the integration's project scope does not narrow them.
    expect(reader.integrations.authorizeTool).toHaveBeenCalledWith({
      integrationId,
      tool: T.usageLimits,
      requiredCapability: C.externalReadDiagnostics,
    });
    const filtered = await reader.call(T.usageLimits, { instanceId: "claude-hub" });
    expect(filtered.structuredContent).toMatchObject({ instances: [{ instanceId: "claude-hub" }] });
  });
});

describe("external allowed project listing", () => {
  it("pages through every allowed project with a cursor, in creation order", async () => {
    // Shell order is not creation order, and hidden projects sit between allowed ones.
    const shells = Array.from({ length: 7 }, (_, index) =>
      projectShell(`project-${index}`, `2026-10-0${index + 1}T00:00:00.000Z`),
    ).toReversed();
    const allowedIds = ["project-0", "project-2", "project-3", "project-5", "project-6"].map((id) =>
      ProjectId.make(id),
    );
    const { call } = fixture([C.externalListProjects], {
      projects: shells,
      projectScope: { kind: "selected", projectIds: allowedIds },
    });

    const seen: Array<string> = [];
    let cursor: string | undefined;
    for (let pageIndex = 0; pageIndex < 5; pageIndex += 1) {
      const result = await call(T.listAllowedProjects, {
        limit: 2,
        ...(cursor === undefined ? {} : { cursor }),
      });
      expect(result.isError).toBeUndefined();
      const content = result.structuredContent as {
        readonly projects: ReadonlyArray<{ readonly projectId: string }>;
        readonly nextCursor: string | null;
      };
      seen.push(...content.projects.map((project) => project.projectId));
      if (content.nextCursor === null) break;
      cursor = content.nextCursor;
    }
    expect(seen).toEqual(allowedIds);
  });

  it("rejects a cursor it did not issue", async () => {
    const { call } = fixture([C.externalListProjects]);
    const result = await call(T.listAllowedProjects, { cursor: "not-a-cursor" });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe("Invalid cursor.");
  });
});
