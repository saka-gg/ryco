import { workspacePlan } from "../workspaceLifecycle.testSupport.ts";
import type { AgentControlWorkspaces } from "../workspaceLifecycle.ts";
import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_CHATS_AUTOMATION_PROJECT_ID,
  AgentControlAutomationId,
  AgentControlAutomationRunId,
  AgentControlIntegrationId,
  AgentControlProposalId,
  AgentControlRequestId,
  EnvironmentId,
  type AgentControlProviderSessionPrincipal,
  OrchestrationProjectShell,
  OrchestrationThreadShell,
  ProjectId,
  ProviderInstanceId,
  RuntimeSessionId,
  ServerProvider,
  ThreadId,
  TurnId,
  WorktreeId,
  LocalTaskError,
  type AgentControlProposal,
  type AgentControlExternalIntegration,
  type LocalTask,
  type MessageId,
  type OrchestrationMessage,
  type OrchestrationShellSnapshot,
} from "@ryco/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Ref, Schema } from "effect";
import { NodeLinkId, type NodeLinkOutbound } from "@ryco/contracts/node-links";

import type { ProjectionSnapshotQueryShape } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { DeviceManager } from "../../device/DeviceManager.ts";
import { FakeDeviceBackend } from "../../device/FakeDeviceBackend.ts";
import type { DeviceServiceShape } from "../../device/Services/DeviceService.ts";
import type {
  AgentControlSessionRecord,
  AgentControlTurnAuthority,
} from "../Services/AgentControlSessionRegistry.ts";
import type { AgentControlProjectPlansShape } from "../Services/AgentControlProjectPlans.ts";
import type { AgentControlAutomationShape } from "../Services/AgentControlAutomation.ts";
import { makeAgentControlActionValidatorFromDeps } from "./AgentControlActionValidator.ts";
import { isRoutineAgentControlAction } from "../routineActions.ts";
import { LINKED_ORIGIN_WRITE_REFUSAL } from "../linkedNodes.ts";

const now = "2026-08-18T00:00:00.000Z";
const projectId = ProjectId.make("project-1");
const providerInstanceId = ProviderInstanceId.make("codex");
const callerThreadId = ThreadId.make("thread-caller");
const targetThreadId = ThreadId.make("thread-target");
const runtimeSessionId = RuntimeSessionId.make("runtime-caller");
const turnId = TurnId.make("turn-caller");

const project = Schema.decodeUnknownSync(OrchestrationProjectShell)({
  id: projectId,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  createdAt: now,
  updatedAt: now,
});

const provider = Schema.decodeUnknownSync(ServerProvider)({
  instanceId: providerInstanceId,
  driver: "codex",
  displayName: "Codex",
  enabled: true,
  installed: true,
  version: "1",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: now,
  models: [{ slug: "gpt-5.6", name: "GPT-5.6", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

const thread = (input: {
  readonly id: ThreadId;
  readonly runtimeMode: "approval-required" | "auto" | "full-access";
  readonly envMode: "local" | "worktree";
  readonly archived?: boolean;
  readonly running?: boolean;
}) =>
  Schema.decodeUnknownSync(OrchestrationThreadShell)({
    id: input.id,
    projectId,
    title: String(input.id),
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6" },
    runtimeMode: input.runtimeMode,
    interactionMode: "default",
    branch: input.envMode === "worktree" ? "feature" : null,
    worktreePath:
      input.envMode === "worktree" ? `/workspace/worktrees/${input.id}` : "/workspace/project",
    worktreeId: input.envMode === "worktree" ? WorktreeId.make(`worktree-${input.id}`) : null,
    latestTurn: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: input.archived ? now : null,
    session: input.running
      ? {
          threadId: input.id,
          status: "running",
          providerName: "codex",
          providerInstanceId,
          runtimeSessionId: input.id === callerThreadId ? runtimeSessionId : "runtime-target",
          runtimeMode: input.runtimeMode,
          activeTurnId: input.id === callerThreadId ? turnId : "turn-target",
          lastError: null,
          updatedAt: now,
        }
      : null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
  });

const session: AgentControlSessionRecord = {
  sessionId: "agent-control-session",
  threadId: callerThreadId,
  providerInstanceId,
  runtimeSessionId,
  grantedCapabilities: [],
  issuedAt: now,
  injectionMode: "codex-http",
};

const authority: AgentControlTurnAuthority = {
  sessionId: session.sessionId,
  threadId: callerThreadId,
  turnId,
  boundAt: now,
};

const makeSnapshot = (
  caller = thread({
    id: callerThreadId,
    runtimeMode: "approval-required",
    envMode: "worktree",
    running: true,
  }),
  target = thread({ id: targetThreadId, runtimeMode: "approval-required", envMode: "worktree" }),
): OrchestrationShellSnapshot => ({
  snapshotSequence: 1,
  projects: [project],
  threads: [caller, target],
  updatedAt: now,
});

const makeValidator = (
  snapshotRef: Ref.Ref<OrchestrationShellSnapshot>,
  providersRef: Ref.Ref<ReadonlyArray<typeof provider>>,
  availableRefs: ReadonlyArray<string> = [],
  revalidateExternal?: (
    integrationId: AgentControlIntegrationId,
  ) => Effect.Effect<AgentControlExternalIntegration>,
  projectPlans?: AgentControlProjectPlansShape,
  automations?: AgentControlAutomationShape,
  deviceService?: DeviceServiceShape,
  workspaces?: typeof AgentControlWorkspaces.Service,
  extra: Partial<Parameters<typeof makeAgentControlActionValidatorFromDeps>[0]> = {},
) =>
  makeAgentControlActionValidatorFromDeps({
    ...extra,
    projections: {
      getShellSnapshot: () => Ref.get(snapshotRef),
    } as unknown as ProjectionSnapshotQueryShape,
    getProviders: Ref.get(providersRef),
    listRefs: () =>
      Effect.succeed({
        refs: availableRefs.map((name) => ({
          name,
          current: name === "main",
          isDefault: name === "main",
          worktreePath: null,
        })),
        isRepo: true,
        hasPrimaryRemote: true,
        nextCursor: null,
        totalCount: availableRefs.length,
      }),
    ...(revalidateExternal === undefined ? {} : { revalidateExternal }),
    ...(projectPlans === undefined ? {} : { projectPlans }),
    ...(automations === undefined ? {} : { automations }),
    ...(deviceService === undefined ? {} : { deviceService }),
    ...(workspaces === undefined ? {} : { workspaces }),
  });

it.effect("binds device plans to exact thread, project, provider, attachment, and version", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const backend = new FakeDeviceBackend();
    backend.bootExternally("FAKE-0001");
    const manager = new DeviceManager({ backend });
    yield* Effect.promise(() => manager.attach(callerThreadId, "FAKE-0001"));
    const deviceState = yield* Effect.promise(() => manager.getThreadState(callerThreadId));
    const descriptor = deviceState.devices.find((device) => device.udid === "FAKE-0001")!;
    const plan = {
      kind: "deviceTap" as const,
      threadId: callerThreadId,
      projectId,
      expectedProjectUpdatedAt: project.updatedAt,
      providerInstanceId,
      udid: descriptor.udid,
      expectedThreadDeviceVersion: deviceState.version,
      expectedAttachedDeviceUdid: descriptor.udid,
      expectedDeviceState: descriptor.state,
      expectedDeviceBootSource: descriptor.bootSource,
      expectedRecording: false,
      executionSummary: "Tap iOS Simulator FAKE-0001",
      riskClass: "device-control" as const,
      x: 10,
      y: 20,
    };
    let submissionManagerAccessed = false;
    const submissionValidator = makeValidator(
      snapshot,
      providers,
      [],
      undefined,
      undefined,
      undefined,
      {
        supported: true,
        manager: new Proxy({} as DeviceManager, {
          get: () => {
            submissionManagerAccessed = true;
            throw new Error("Submission touched DeviceService before acceptance.");
          },
        }),
      },
    );
    const validator = makeValidator(snapshot, providers, [], undefined, undefined, undefined, {
      supported: true,
      manager,
    });

    const principal = yield* submissionValidator.validateSubmission({ session, authority, plan });
    assert.isFalse(submissionManagerAccessed);
    const wrongProvider = yield* Effect.flip(
      submissionValidator.validateSubmission({
        session,
        authority,
        plan: { ...plan, providerInstanceId: ProviderInstanceId.make("other") },
      }),
    );
    assert.strictEqual(wrongProvider.reason, "project-scope");
    const wrongThread = yield* Effect.flip(
      submissionValidator.validateSubmission({
        session,
        authority,
        plan: { ...plan, threadId: targetThreadId },
      }),
    );
    assert.strictEqual(wrongThread.reason, "project-scope");

    const proposal: AgentControlProposal = {
      proposalId: AgentControlProposalId.make("proposal-device"),
      requestId: AgentControlRequestId.make("request-device"),
      principal,
      planVersion: 1,
      plan,
      planDigest: "d".repeat(64),
      riskTags: [],
      promptSummary: null,
      status: "approved",
      createdAt: now,
      updatedAt: now,
      expiresAt: "2099-01-01T00:00:00.000Z",
      decidedAt: now,
      result: null,
    };
    yield* validator.revalidateExecution(proposal);

    yield* Ref.set(snapshot, {
      ...makeSnapshot(),
      projects: [{ ...project, updatedAt: "2026-08-18T00:00:01.000Z" }],
    });
    const staleProject = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(staleProject.reason, "project-stale");
    yield* Ref.set(snapshot, makeSnapshot());

    yield* Effect.promise(() => manager.detach(callerThreadId));
    const stale = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(stale.reason, "thread-stale");
    yield* Effect.promise(() => manager.dispose());
  }),
);

it.effect("rejects a boot plan for a device deliberately attached to another thread", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const manager = new DeviceManager({ backend: new FakeDeviceBackend() });
    yield* Effect.promise(() => manager.attach(targetThreadId, "FAKE-0001"));
    const callerState = yield* Effect.promise(() => manager.getThreadState(callerThreadId));
    const descriptor = callerState.devices.find((device) => device.udid === "FAKE-0001")!;
    const plan = {
      kind: "deviceBoot" as const,
      threadId: callerThreadId,
      projectId,
      expectedProjectUpdatedAt: project.updatedAt,
      providerInstanceId,
      udid: descriptor.udid,
      expectedThreadDeviceVersion: callerState.version,
      expectedAttachedDeviceUdid: null,
      expectedDeviceState: descriptor.state,
      expectedDeviceBootSource: descriptor.bootSource,
      expectedRecording: false,
      executionSummary: "Boot iOS Simulator FAKE-0001",
      riskClass: "device-lifecycle" as const,
    };
    const validator = makeValidator(snapshot, providers, [], undefined, undefined, undefined, {
      supported: true,
      manager,
    });
    const principal = yield* validator.validateSubmission({ session, authority, plan });
    const proposal: AgentControlProposal = {
      proposalId: AgentControlProposalId.make("proposal-cross-thread-device"),
      requestId: AgentControlRequestId.make("request-cross-thread-device"),
      principal,
      planVersion: 1,
      plan,
      planDigest: "e".repeat(64),
      riskTags: [],
      promptSummary: null,
      status: "approved",
      createdAt: now,
      updatedAt: now,
      expiresAt: "2099-01-01T00:00:00.000Z",
      decidedAt: now,
      result: null,
    };

    const rejected = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(rejected.reason, "thread-stale");
    yield* Effect.promise(() => manager.dispose());
  }),
);

it.effect("binds a device consent to the caller's scope and to the task that asked", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const backend = new FakeDeviceBackend();
    backend.bootExternally("FAKE-0001");
    const manager = new DeviceManager({ backend });
    yield* Effect.promise(() => manager.attach(callerThreadId, "FAKE-0001"));
    const plan = {
      kind: "deviceControlConsent" as const,
      threadId: callerThreadId,
      projectId,
      providerInstanceId,
      udid: "FAKE-0001" as never,
    };
    const validator = makeValidator(snapshot, providers, [], undefined, undefined, undefined, {
      supported: true,
      manager,
    });

    const principal = yield* validator.validateSubmission({ session, authority, plan });
    assert.deepInclude(principal, { kind: "provider-session", turnId, runtimeSessionId });
    for (const outOfScope of [
      { ...plan, threadId: targetThreadId },
      { ...plan, projectId: ProjectId.make("project-other") },
      { ...plan, providerInstanceId: ProviderInstanceId.make("other") },
    ]) {
      const refused = yield* Effect.flip(
        validator.validateSubmission({ session, authority, plan: outOfScope }),
      );
      assert.strictEqual(refused.reason, "project-scope");
    }
    const unsupported = yield* Effect.flip(
      makeValidator(snapshot, providers).validateSubmission({ session, authority, plan }),
    );
    assert.strictEqual(unsupported.reason, "invalid-plan");

    const integration: AgentControlExternalIntegration = {
      integrationId: AgentControlIntegrationId.make("integration-device-consent"),
      displayName: "External Codex",
      clientKind: "codex",
      projectScope: { kind: "all" },
      capabilities: Object.values(AGENT_CONTROL_CAPABILITIES),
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
    };
    const external = yield* Effect.flip(
      validator.validateExternalSubmission({ integration, plan }),
    );
    assert.strictEqual(external.reason, "privilege-escalation");
    assert.strictEqual(external.detail, "External integrations cannot control devices.");

    const proposal: AgentControlProposal = {
      proposalId: AgentControlProposalId.make("proposal-device-consent"),
      requestId: AgentControlRequestId.make("request-device-consent"),
      principal,
      planVersion: 1,
      plan,
      planDigest: "c".repeat(64),
      riskTags: [],
      promptSummary: null,
      status: "approved",
      createdAt: now,
      updatedAt: now,
      expiresAt: "2099-01-01T00:00:00.000Z",
      decidedAt: now,
      result: null,
    };
    yield* validator.revalidateExecution(proposal);

    // An external principal can never carry one, even as an approved proposal.
    const externalProposal = yield* Effect.flip(
      makeValidator(
        snapshot,
        providers,
        [],
        () => Effect.succeed(integration),
        undefined,
        undefined,
        {
          supported: true,
          manager,
        },
      ).revalidateExecution({
        ...proposal,
        principal: {
          kind: "external-integration",
          integrationId: integration.integrationId,
          projectId,
          runtimeMode: "approval-required",
          envMode: "worktree",
        },
      }),
    );
    assert.strictEqual(externalProposal.reason, "privilege-escalation");

    // The task that asked has ended: a later approval grants nothing.
    const nextTurn = thread({
      id: callerThreadId,
      runtimeMode: "approval-required",
      envMode: "worktree",
      running: true,
    });
    yield* Ref.set(
      snapshot,
      makeSnapshot({
        ...nextTurn,
        session: { ...nextTurn.session!, activeTurnId: TurnId.make("turn-next") },
      }),
    );
    const ended = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(ended.reason, "caller-stale");
    assert.strictEqual(ended.detail, "The task that asked has ended.");
    yield* Ref.set(
      snapshot,
      makeSnapshot({
        ...nextTurn,
        session: { ...nextTurn.session!, runtimeSessionId: RuntimeSessionId.make("runtime-next") },
      }),
    );
    assert.strictEqual(
      (yield* Effect.flip(validator.revalidateExecution(proposal))).reason,
      "caller-stale",
    );
    yield* Ref.set(snapshot, makeSnapshot());

    // The device is watched from a second thread, or no longer attached here.
    yield* Effect.promise(() => manager.attach(targetThreadId, "FAKE-0001"));
    const shared = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(shared.reason, "thread-stale");
    assert.strictEqual(shared.detail, "The device is no longer attached to this thread only.");
    yield* Effect.promise(() => manager.detach(targetThreadId));
    yield* validator.revalidateExecution(proposal);
    yield* Effect.promise(() => manager.detach(callerThreadId));
    const detached = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(detached.reason, "thread-stale");
    yield* Effect.promise(() => manager.dispose());
  }),
);

it.effect(
  "binds a terminal consent to the caller's scope, a user terminal and the asking task",
  () =>
    Effect.gen(function* () {
      const snapshot = yield* Ref.make(makeSnapshot());
      const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
      const plan = {
        kind: "terminalControlConsent" as const,
        threadId: callerThreadId,
        projectId,
        providerInstanceId,
        terminalId: "default",
      };
      const validator = makeValidator(snapshot, providers);

      const principal = yield* validator.validateSubmission({ session, authority, plan });
      assert.deepInclude(principal, { kind: "provider-session", turnId, runtimeSessionId });
      for (const outOfScope of [
        { ...plan, threadId: targetThreadId },
        { ...plan, projectId: ProjectId.make("project-other") },
        { ...plan, providerInstanceId: ProviderInstanceId.make("other") },
      ]) {
        const refused = yield* Effect.flip(
          validator.validateSubmission({ session, authority, plan: outOfScope }),
        );
        assert.strictEqual(refused.reason, "project-scope");
      }
      // The agent's own terminals never need a consent.
      const own = yield* Effect.flip(
        validator.validateSubmission({
          session,
          authority,
          plan: { ...plan, terminalId: "agent-1" },
        }),
      );
      assert.strictEqual(own.reason, "invalid-plan");

      const integration: AgentControlExternalIntegration = {
        integrationId: AgentControlIntegrationId.make("integration-terminal-consent"),
        displayName: "External Codex",
        clientKind: "codex",
        projectScope: { kind: "all" },
        capabilities: Object.values(AGENT_CONTROL_CAPABILITIES),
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
      };
      const external = yield* Effect.flip(
        validator.validateExternalSubmission({ integration, plan }),
      );
      assert.strictEqual(external.reason, "privilege-escalation");
      assert.strictEqual(external.detail, "External integrations cannot control terminals.");

      const proposal: AgentControlProposal = {
        proposalId: AgentControlProposalId.make("proposal-terminal-consent"),
        requestId: AgentControlRequestId.make("request-terminal-consent"),
        principal,
        planVersion: 1,
        plan,
        planDigest: "d".repeat(64),
        riskTags: [],
        promptSummary: null,
        status: "approved",
        createdAt: now,
        updatedAt: now,
        expiresAt: "2099-01-01T00:00:00.000Z",
        decidedAt: now,
        result: null,
      };
      yield* validator.revalidateExecution(proposal);
      // An approved plan for another thread or an agent terminal still grants nothing.
      assert.strictEqual(
        (yield* Effect.flip(
          validator.revalidateExecution({
            ...proposal,
            plan: { ...plan, threadId: targetThreadId },
          }),
        )).reason,
        "project-scope",
      );
      assert.strictEqual(
        (yield* Effect.flip(
          validator.revalidateExecution({ ...proposal, plan: { ...plan, terminalId: "agent-2" } }),
        )).reason,
        "invalid-plan",
      );

      // An external principal can never carry one, even as an approved proposal.
      const externalProposal = yield* Effect.flip(
        makeValidator(snapshot, providers, [], () =>
          Effect.succeed(integration),
        ).revalidateExecution({
          ...proposal,
          principal: {
            kind: "external-integration",
            integrationId: integration.integrationId,
            projectId,
            runtimeMode: "approval-required",
            envMode: "worktree",
          },
        }),
      );
      assert.strictEqual(externalProposal.reason, "privilege-escalation");

      // The task that asked has ended: a later approval grants nothing.
      const nextTurn = thread({
        id: callerThreadId,
        runtimeMode: "approval-required",
        envMode: "worktree",
        running: true,
      });
      yield* Ref.set(
        snapshot,
        makeSnapshot({
          ...nextTurn,
          session: { ...nextTurn.session!, activeTurnId: TurnId.make("turn-next") },
        }),
      );
      const ended = yield* Effect.flip(validator.revalidateExecution(proposal));
      assert.strictEqual(ended.reason, "caller-stale");
      assert.strictEqual(ended.detail, "The task that asked has ended.");
    }),
);

it.effect("scopes project mutations and allows closed non-secret settings plans", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    let revalidations = 0;
    const projectPlans: AgentControlProjectPlansShape = {
      prepareCreate: () => Effect.die("unused"),
      prepareUpdate: () => Effect.die("unused"),
      prepareRemove: () => Effect.die("unused"),
      revalidate: () =>
        Effect.sync(() => {
          revalidations += 1;
        }),
    };
    const validator = makeValidator(snapshot, providers, [], undefined, projectPlans);
    const state = {
      title: project.title,
      workspaceRoot: project.workspaceRoot,
      repositoryIdentityKey: null,
      updatedAt: project.updatedAt,
    } as const;

    yield* validator.validateSubmission({
      session,
      authority,
      plan: {
        kind: "updateProject",
        projectId,
        before: state,
        after: {
          title: "Renamed",
          workspaceRoot: state.workspaceRoot,
          repositoryIdentityKey: state.repositoryIdentityKey,
        },
      },
    });
    assert.strictEqual(revalidations, 1);

    const scopeError = yield* Effect.flip(
      validator.validateSubmission({
        session,
        authority,
        plan: {
          kind: "removeProject",
          projectId: ProjectId.make("project-other"),
          expected: state,
          expectedThreadIds: [],
          force: false,
        },
      }),
    );
    assert.strictEqual(scopeError.reason, "project-scope");

    const settingsPrincipal = yield* validator.validateSubmission({
      session,
      authority,
      plan: {
        kind: "changeSettings",
        change: { kind: "legacyTokenStreaming", before: false, after: true },
      },
    });
    assert.strictEqual(settingsPrincipal.kind, "provider-session");
  }),
);

it.effect("verifies an exact worktree base ref before creating a proposal", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const plan = {
      kind: "createThreads" as const,
      entries: [
        {
          projectId,
          title: "New task",
          prompt: "Implement it",
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6" },
          runtimeMode: "approval-required" as const,
          envMode: "worktree" as const,
          baseRef: "main",
        },
      ],
    };

    const unavailable = yield* Effect.flip(
      makeValidator(snapshot, providers).validateSubmission({ session, authority, plan }),
    );
    assert.strictEqual(unavailable.reason, "worktree-preflight");

    yield* makeValidator(snapshot, providers, ["main"]).validateSubmission({
      session,
      authority,
      plan,
    });
  }),
);

it.effect("lets a temporary chat delegate locally but not create a worktree", () =>
  Effect.gen(function* () {
    const caller = thread({
      id: callerThreadId,
      runtimeMode: "approval-required",
      envMode: "local",
      running: true,
    });
    const snapshot = yield* Ref.make(
      makeSnapshot({
        ...caller,
        temporary: { rule: { afterMinutes: 60, onClose: false, onSettle: false }, since: now },
      }),
    );
    const validator = makeValidator(
      snapshot,
      yield* Ref.make<ReadonlyArray<typeof provider>>([provider]),
    );
    const submit = (envMode: "local" | "worktree") =>
      validator.validateSubmission({
        session,
        authority,
        plan: {
          kind: "createThreads",
          entries: [
            {
              projectId,
              title: "New task",
              prompt: "Implement it",
              modelSelection: caller.modelSelection,
              runtimeMode: caller.runtimeMode,
              envMode,
            },
          ],
        },
      });
    const refused = yield* Effect.flip(submit("worktree"));
    assert.match(refused.detail, /Temporary chats/);
    yield* submit("local");
  }),
);

it.effect("blocks runtime and worktree privilege escalation before proposal creation", () =>
  Effect.gen(function* () {
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);

    const runtimeSnapshot = yield* Ref.make(
      makeSnapshot(
        undefined,
        thread({ id: targetThreadId, runtimeMode: "full-access", envMode: "worktree" }),
      ),
    );
    const runtimeError = yield* Effect.flip(
      makeValidator(runtimeSnapshot, providers).validateSubmission({
        session,
        authority,
        plan: {
          kind: "updateThread",
          threadId: targetThreadId,
          title: "No elevation",
        },
      }),
    );
    assert.strictEqual(runtimeError.reason, "privilege-escalation");

    const localSnapshot = yield* Ref.make(
      makeSnapshot(
        undefined,
        thread({ id: targetThreadId, runtimeMode: "approval-required", envMode: "local" }),
      ),
    );
    const localError = yield* Effect.flip(
      makeValidator(localSnapshot, providers).validateSubmission({
        session,
        authority,
        plan: {
          kind: "sendMessage",
          threadId: targetThreadId,
          text: "No checkout proxy",
          delivery: "queue",
        },
      }),
    );
    assert.strictEqual(localError.reason, "worktree-escalation");
  }),
);

it.effect("lets an agent report only on its own thread's goal", () =>
  Effect.gen(function* () {
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const goal = {
      objective: "Ship the release notes",
      status: "active",
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: now,
      updatedAt: now,
    } as const;
    const caller = thread({
      id: callerThreadId,
      runtimeMode: "approval-required",
      envMode: "worktree",
      running: true,
    });
    const target = thread({
      id: targetThreadId,
      runtimeMode: "approval-required",
      envMode: "worktree",
    });
    const snapshot = yield* Ref.make(makeSnapshot({ ...caller, goal }, { ...target, goal }));
    const validator = makeValidator(snapshot, providers);
    const submit = (plan: AgentControlProposal["plan"]) =>
      validator.validateSubmission({ session, authority, plan });

    yield* submit({ kind: "updateThread", threadId: callerThreadId, goalStatus: "complete" });
    yield* submit({ kind: "updateThread", threadId: callerThreadId, goalStatus: "blocked" });

    const otherThread = yield* Effect.flip(
      submit({ kind: "updateThread", threadId: targetThreadId, goalStatus: "complete" }),
    );
    assert.strictEqual(otherThread.reason, "project-scope");

    const both = yield* Effect.flip(
      submit({
        kind: "updateThread",
        threadId: callerThreadId,
        goalStatus: "complete",
        persistentGoal: "Another goal",
      }),
    );
    assert.strictEqual(both.reason, "invalid-plan");

    yield* Ref.set(snapshot, makeSnapshot(caller, target));
    const noGoal = yield* Effect.flip(
      submit({ kind: "updateThread", threadId: callerThreadId, goalStatus: "complete" }),
    );
    assert.strictEqual(noGoal.reason, "invalid-plan");
  }),
);

it.effect("revalidates target state and provider/model availability at execution time", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const validator = makeValidator(snapshot, providers);
    const principal = yield* validator.validateSubmission({
      session,
      authority,
      plan: {
        kind: "sendMessage",
        threadId: targetThreadId,
        text: "Continue",
        delivery: "queue",
      },
    });
    const proposal: AgentControlProposal = {
      proposalId: AgentControlProposalId.make("proposal-1"),
      requestId: AgentControlRequestId.make("request-1"),
      principal,
      planVersion: 1,
      plan: {
        kind: "sendMessage",
        threadId: targetThreadId,
        text: "Continue",
        delivery: "queue",
      },
      planDigest: "a".repeat(64),
      riskTags: [],
      promptSummary: null,
      status: "approved",
      createdAt: now,
      updatedAt: now,
      expiresAt: "2099-01-01T00:00:00.000Z",
      decidedAt: now,
      result: null,
    };

    yield* Ref.set(snapshot, { ...makeSnapshot(), threads: [makeSnapshot().threads[0]!] });
    const deleted = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(deleted.reason, "thread-unavailable");

    yield* Ref.set(
      snapshot,
      makeSnapshot(
        undefined,
        thread({ id: targetThreadId, runtimeMode: "auto", envMode: "worktree" }),
      ),
    );
    const changed = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(changed.reason, "privilege-escalation");

    yield* Ref.set(
      snapshot,
      makeSnapshot(
        undefined,
        thread({
          id: targetThreadId,
          runtimeMode: "approval-required",
          envMode: "worktree",
          archived: true,
        }),
      ),
    );
    const archived = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(archived.reason, "thread-unavailable");

    yield* Ref.set(snapshot, makeSnapshot());
    yield* Ref.set(providers, [{ ...provider, models: [] }]);
    const missingModel = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(missingModel.reason, "model-unavailable");

    yield* Ref.set(providers, []);
    const unavailable = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(unavailable.reason, "provider-unavailable");
  }),
);

it.effect("allows an approved proposal to execute after the origin turn is torn down", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const validator = makeValidator(snapshot, providers);
    const plan = {
      kind: "updateThread" as const,
      threadId: targetThreadId,
      title: "Approved title",
    };
    const principal = yield* validator.validateSubmission({ session, authority, plan });
    const originStopped = thread({
      id: callerThreadId,
      runtimeMode: "approval-required",
      envMode: "worktree",
    });
    yield* Ref.set(snapshot, makeSnapshot(originStopped));

    yield* validator.revalidateExecution({
      proposalId: AgentControlProposalId.make("proposal-origin-stopped"),
      requestId: AgentControlRequestId.make("request-origin-stopped"),
      principal,
      planVersion: 1,
      plan,
      planDigest: "b".repeat(64),
      riskTags: [],
      promptSummary: null,
      status: "approved",
      createdAt: now,
      updatedAt: now,
      expiresAt: "2099-01-01T00:00:00.000Z",
      decidedAt: now,
      result: null,
    });
  }),
);

it.effect("binds external proposals to current scope and revalidates grants before execution", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const integrationId = AgentControlIntegrationId.make("integration-validator");
    const integrationRef = yield* Ref.make<AgentControlExternalIntegration>({
      integrationId,
      displayName: "External Codex",
      clientKind: "codex",
      projectScope: { kind: "selected", projectIds: [projectId] },
      capabilities: [
        AGENT_CONTROL_CAPABILITIES.externalCreateTask,
        AGENT_CONTROL_CAPABILITIES.externalReadTask,
      ],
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
    const validator = makeValidator(snapshot, providers, [], () => Ref.get(integrationRef));
    const plan = {
      kind: "createThreads" as const,
      entries: [
        {
          projectId,
          title: "External task",
          prompt: "Run the focused fix.",
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6", options: [] },
          runtimeMode: "approval-required" as const,
          envMode: "worktree" as const,
        },
      ],
    };
    const principal = yield* validator.validateExternalSubmission({
      integration: yield* Ref.get(integrationRef),
      plan,
    });
    assert.strictEqual(principal.kind, "external-integration");
    assert.strictEqual(principal.projectId, projectId);

    const proposal: AgentControlProposal = {
      proposalId: AgentControlProposalId.make("proposal-external"),
      requestId: AgentControlRequestId.make("request-external"),
      principal,
      planVersion: 1,
      plan,
      planDigest: "c".repeat(64),
      riskTags: [],
      promptSummary: "External integration requested one task",
      status: "approved",
      createdAt: now,
      updatedAt: now,
      expiresAt: "2099-01-01T00:00:00.000Z",
      decidedAt: now,
      result: null,
    };
    yield* validator.revalidateExecution(proposal);

    yield* Ref.update(integrationRef, (current) => ({ ...current, capabilities: [] }));
    const changed = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(changed.reason, "caller-stale");
  }),
);

it.effect("hands over only the caller's own artifacts, checked again before execution", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const page = {
      type: "file" as const,
      id: "thread-caller-0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f-html",
      name: "mockup.html",
      mimeType: "text/html",
      sizeBytes: 10,
    };
    const message = (id: string, role: "user" | "assistant") =>
      ({
        id,
        role,
        text: " ",
        attachments: [page],
        turnId: null,
        streaming: false,
        createdAt: now,
        updatedAt: now,
      }) as unknown as OrchestrationMessage;
    const messages = yield* Ref.make([
      message("render-1", "assistant"),
      message("upload-1", "user"),
    ]);
    const validator = makeAgentControlActionValidatorFromDeps({
      projections: {
        getShellSnapshot: () => Ref.get(snapshot),
        getThreadMessageById: (input: { threadId: ThreadId; messageId: MessageId }) =>
          Ref.get(messages).pipe(
            Effect.map((list) =>
              Option.fromNullishOr(
                input.threadId === callerThreadId
                  ? list.find((entry) => entry.id === input.messageId)
                  : undefined,
              ),
            ),
          ),
      } as unknown as ProjectionSnapshotQueryShape,
      getProviders: Ref.get(providers),
      listRefs: () => Effect.die("unused"),
    });
    const planWith = (artifacts: ReadonlyArray<string>) => ({
      kind: "createThreads" as const,
      entries: [
        {
          projectId,
          title: "Improve the mockup",
          prompt: "Research a better layout for the handed-over mockup.",
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6", options: [] },
          runtimeMode: "approval-required" as const,
          envMode: "worktree" as const,
          artifacts,
        },
      ],
    });
    const plan = planWith([`render-1:${page.id}`]);
    const principal = yield* validator.validateSubmission({ session, authority, plan });

    // A user's own upload is not an artifact, and an unknown message names none.
    for (const artifacts of [[`upload-1:${page.id}`], [`missing:${page.id}`]]) {
      const error = yield* Effect.flip(
        validator.validateSubmission({ session, authority, plan: planWith(artifacts) }),
      );
      assert.strictEqual(error.reason, "artifact-unavailable");
    }

    const proposal: AgentControlProposal = {
      proposalId: AgentControlProposalId.make("proposal-handoff"),
      requestId: AgentControlRequestId.make("request-handoff"),
      principal,
      planVersion: 1,
      plan,
      planDigest: "d".repeat(64),
      riskTags: [],
      promptSummary: "Create 1 thread",
      status: "approved",
      createdAt: now,
      updatedAt: now,
      expiresAt: "2099-01-01T00:00:00.000Z",
      decidedAt: now,
      result: null,
    };
    yield* validator.revalidateExecution(proposal);
    // A revert since submission dropped the artifact's message.
    yield* Ref.set(messages, []);
    const reverted = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(reverted.reason, "artifact-unavailable");
  }),
);

it.effect("never lets an external integration hand over artifacts", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const integration: AgentControlExternalIntegration = {
      integrationId: AgentControlIntegrationId.make("integration-handoff"),
      displayName: "External Codex",
      clientKind: "codex",
      projectScope: { kind: "selected", projectIds: [projectId] },
      capabilities: [AGENT_CONTROL_CAPABILITIES.externalCreateTask],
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
    };
    const error = yield* Effect.flip(
      makeValidator(snapshot, providers, [], () =>
        Effect.succeed(integration),
      ).validateExternalSubmission({
        integration,
        plan: {
          kind: "createThreads",
          entries: [
            {
              projectId,
              title: "External task",
              prompt: "Run the focused fix.",
              modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6", options: [] },
              runtimeMode: "approval-required",
              envMode: "worktree",
              artifacts: ["render-1:thread-caller-page"],
            },
          ],
        },
      }),
    );
    assert.strictEqual(error.reason, "invalid-plan");
  }),
);

it.effect("gives an agent's heartbeat the send rules of its own chat", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(
      makeSnapshot(
        undefined,
        thread({ id: targetThreadId, runtimeMode: "approval-required", envMode: "local" }),
      ),
    );
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const automations = {
      validateLifecyclePlan: () => Effect.void,
      // Updates read the schedule; its own record is all the checks below need.
      get: () => Effect.succeed({}),
    } as unknown as AgentControlAutomationShape;
    const validator = makeValidator(snapshot, providers, [], undefined, undefined, automations);
    const plan = (target: ThreadId) => ({
      kind: "createAutomation" as const,
      automationId: AgentControlAutomationId.make("automation-agent-heartbeat"),
      definition: {
        execution: {
          projectId,
          title: "Check CI",
          prompt: "Check CI and continue.",
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6", options: [] },
          runtimeMode: "approval-required" as const,
          envMode: "worktree" as const,
          target: { kind: "thread" as const, threadId: target },
        },
        schedule: { kind: "once" as const, runAt: "2099-01-01T00:00:00.000Z" },
        enabled: true,
      },
    });
    // The caller works in a worktree: it may not queue into a shared local checkout, as it may
    // not message one.
    const shared = yield* Effect.flip(
      validator.validateSubmission({ session, authority, plan: plan(targetThreadId) }),
    );
    assert.strictEqual(shared.reason, "worktree-escalation");
    // Its own chat is fine.
    yield* validator.validateSubmission({ session, authority, plan: plan(callerThreadId) });
    const created = plan(callerThreadId).definition;
    const update = (after: typeof created, beforeTarget = callerThreadId) => ({
      kind: "updateAutomation" as const,
      automationId: plan(callerThreadId).automationId,
      before: {
        revision: 1,
        definition: {
          ...created,
          execution: {
            ...created.execution,
            target: { kind: "thread" as const, threadId: beforeTarget },
          },
        },
        cancelled: false,
        updatedAt: now,
      },
      after,
    });
    // A disabled update that moves the heartbeat to another chat is checked all the same: the
    // owner enabling it later must not let the new chat skip the agent's send rules.
    const movedWhileDisabled = yield* Effect.flip(
      validator.validateSubmission({
        session,
        authority,
        plan: update({ ...plan(targetThreadId).definition, enabled: false }),
      }),
    );
    assert.strictEqual(movedWhileDisabled.reason, "worktree-escalation");
    // A heartbeat whose chat was deleted can still be disabled (it keeps the chat).
    const deleted = ThreadId.make("thread-deleted");
    const keepsDeleted = {
      ...created,
      execution: { ...created.execution, target: { kind: "thread" as const, threadId: deleted } },
      enabled: false,
    };
    yield* validator.validateSubmission({
      session,
      authority,
      plan: update(keepsDeleted, deleted),
    });
  }),
);

it.effect(
  "keeps an integration's heartbeat within its grants at every run, not its own modes",
  () =>
    Effect.gen(function* () {
      const snapshot = yield* Ref.make(
        makeSnapshot(
          undefined,
          thread({ id: targetThreadId, runtimeMode: "approval-required", envMode: "worktree" }),
        ),
      );
      const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
      const integration: AgentControlExternalIntegration = {
        integrationId: AgentControlIntegrationId.make("integration-heartbeat-ceiling"),
        displayName: "External scheduler",
        clientKind: "generic-mcp",
        projectScope: { kind: "selected", projectIds: [projectId] },
        // No full access and no shared checkout: its ceiling is approval-required in a worktree.
        capabilities: [
          AGENT_CONTROL_CAPABILITIES.externalCreateTask,
          AGENT_CONTROL_CAPABILITIES.externalManageAutomations,
          AGENT_CONTROL_CAPABILITIES.externalControlThreads,
        ],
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
      };
      const automations = {
        validateLifecyclePlan: () => Effect.void,
        validateRun: () => Effect.void,
      } as unknown as AgentControlAutomationShape;
      const validator = makeValidator(
        snapshot,
        providers,
        [],
        () => Effect.succeed(integration),
        undefined,
        automations,
      );
      const execution = {
        projectId,
        title: "Check CI",
        prompt: "Check CI and continue.",
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6", options: [] },
        // Above the integration's ceiling: only full access is gated by a grant of its own.
        runtimeMode: "auto" as const,
        envMode: "worktree" as const,
        target: { kind: "thread" as const, threadId: targetThreadId },
      };
      const principal = yield* validator.validateExternalSubmission({
        integration,
        plan: {
          kind: "createAutomation",
          automationId: AgentControlAutomationId.make("automation-external-heartbeat"),
          definition: {
            execution,
            schedule: { kind: "once", runAt: "2099-01-01T00:00:00.000Z" },
            enabled: true,
          },
        },
      });
      const run: AgentControlProposal = {
        proposalId: AgentControlProposalId.make("proposal-external-heartbeat-run"),
        requestId: AgentControlRequestId.make("request-external-heartbeat-run"),
        principal,
        planVersion: 1,
        plan: {
          kind: "automationRun",
          automationId: AgentControlAutomationId.make("automation-external-heartbeat"),
          runId: AgentControlAutomationRunId.make("run-external-heartbeat"),
          automationRevision: 1,
          scheduledFor: now,
          coalescedOccurrences: 0,
          execution,
        },
        planDigest: "e".repeat(64),
        riskTags: [],
        promptSummary: "Run the heartbeat",
        status: "approved",
        createdAt: now,
        updatedAt: now,
        expiresAt: "2099-01-01T00:00:00.000Z",
        decidedAt: now,
        result: null,
      };
      yield* validator.revalidateExecution(run);
      // The person raises the chat to auto: a message from the integration could no longer go
      // there, so neither does its heartbeat's run.
      yield* Ref.set(
        snapshot,
        makeSnapshot(
          undefined,
          thread({ id: targetThreadId, runtimeMode: "auto", envMode: "worktree" }),
        ),
      );
      const raised = yield* Effect.flip(validator.revalidateExecution(run));
      assert.strictEqual(raised.reason, "privilege-escalation");
    }),
);

it.effect("binds external automation proposals to project, provider, and current grants", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const integrationId = AgentControlIntegrationId.make("integration-automation-validator");
    const integrationRef = yield* Ref.make<AgentControlExternalIntegration>({
      integrationId,
      displayName: "External scheduler",
      clientKind: "generic-mcp",
      projectScope: { kind: "selected", projectIds: [projectId] },
      capabilities: [
        AGENT_CONTROL_CAPABILITIES.externalCreateTask,
        AGENT_CONTROL_CAPABILITIES.externalManageAutomations,
      ],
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
    const automations = {
      validateLifecyclePlan: () => Effect.void,
    } as unknown as AgentControlAutomationShape;
    const validator = makeValidator(
      snapshot,
      providers,
      [],
      () => Ref.get(integrationRef),
      undefined,
      automations,
    );
    const plan = {
      kind: "createAutomation" as const,
      automationId: AgentControlAutomationId.make("automation-external-scope"),
      definition: {
        execution: {
          projectId,
          title: "Scoped scheduled task",
          prompt: "Prepare one exact proposal when due.",
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6", options: [] },
          runtimeMode: "approval-required" as const,
          envMode: "worktree" as const,
        },
        schedule: { kind: "once" as const, runAt: "2099-01-01T00:00:00.000Z" },
        enabled: true,
      },
    };

    const principal = yield* validator.validateExternalSubmission({
      integration: yield* Ref.get(integrationRef),
      plan,
    });
    const proposal: AgentControlProposal = {
      proposalId: AgentControlProposalId.make("proposal-external-automation"),
      requestId: AgentControlRequestId.make("request-external-automation"),
      principal,
      planVersion: 1,
      plan,
      planDigest: "d".repeat(64),
      riskTags: [],
      promptSummary: "Create a governed automation",
      status: "approved",
      createdAt: now,
      updatedAt: now,
      expiresAt: "2099-01-01T00:00:00.000Z",
      decidedAt: now,
      result: null,
    };
    yield* validator.revalidateExecution(proposal);

    // Only the owner may let a schedule run without asking.
    const unattended = yield* Effect.flip(
      validator.validateExternalSubmission({
        integration: yield* Ref.get(integrationRef),
        plan: { ...plan, definition: { ...plan.definition, runPolicy: "run-without-asking" } },
      }),
    );
    assert.strictEqual(unattended.reason, "privilege-escalation");

    // A heartbeat runs into an open chat of its own project, and nowhere else.
    const heartbeat = (threadId: ThreadId) => ({
      ...plan,
      definition: {
        ...plan.definition,
        execution: { ...plan.definition.execution, target: { kind: "thread" as const, threadId } },
      },
    });
    // Queueing into an existing chat is thread control: without that grant, refused.
    const noThreadControl = yield* Effect.flip(
      validator.validateExternalSubmission({
        integration: yield* Ref.get(integrationRef),
        plan: heartbeat(targetThreadId),
      }),
    );
    assert.strictEqual(noThreadControl.reason, "privilege-escalation");
    yield* Ref.update(integrationRef, (integration) => ({
      ...integration,
      capabilities: [
        ...integration.capabilities,
        AGENT_CONTROL_CAPABILITIES.externalControlThreads,
      ],
    }));
    yield* validator.validateExternalSubmission({
      integration: yield* Ref.get(integrationRef),
      plan: heartbeat(targetThreadId),
    });
    // Within the integration's ceiling: no shared checkout without that grant, whatever the
    // definition's own envMode says.
    yield* Ref.set(
      snapshot,
      makeSnapshot(
        undefined,
        thread({ id: targetThreadId, runtimeMode: "approval-required", envMode: "local" }),
      ),
    );
    const sharedCheckout = yield* Effect.flip(
      validator.validateExternalSubmission({
        integration: yield* Ref.get(integrationRef),
        plan: heartbeat(targetThreadId),
      }),
    );
    assert.strictEqual(sharedCheckout.reason, "worktree-escalation");
    yield* Ref.set(snapshot, makeSnapshot());
    const unknownChat = yield* Effect.flip(
      validator.validateExternalSubmission({
        integration: yield* Ref.get(integrationRef),
        plan: heartbeat(ThreadId.make("thread-unknown")),
      }),
    );
    assert.strictEqual(unknownChat.reason, "thread-unavailable");
    yield* Ref.set(snapshot, {
      ...makeSnapshot(),
      threads: makeSnapshot().threads.map((thread) =>
        thread.id === targetThreadId ? { ...thread, archivedAt: now } : thread,
      ),
    });
    const archivedChat = yield* Effect.flip(
      validator.validateExternalSubmission({
        integration: yield* Ref.get(integrationRef),
        plan: heartbeat(targetThreadId),
      }),
    );
    assert.strictEqual(archivedChat.reason, "thread-unavailable");
    // Disabling a heartbeat whose chat was archived still goes through.
    const created = heartbeat(targetThreadId).definition;
    yield* validator.validateExternalSubmission({
      integration: yield* Ref.get(integrationRef),
      plan: {
        kind: "updateAutomation",
        automationId: plan.automationId,
        before: { revision: 1, definition: created, cancelled: false, updatedAt: now },
        after: { ...created, enabled: false },
      },
    });
    yield* Ref.set(snapshot, makeSnapshot());

    const deniedScope = yield* Effect.flip(
      validator.validateExternalSubmission({
        integration: {
          ...(yield* Ref.get(integrationRef)),
          projectScope: { kind: "selected", projectIds: [] },
        },
        plan,
      }),
    );
    assert.strictEqual(deniedScope.reason, "project-scope");

    yield* Ref.update(integrationRef, (current) => ({
      ...current,
      capabilities: [AGENT_CONTROL_CAPABILITIES.externalCreateTask],
    }));
    const revoked = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(revoked.reason, "caller-stale");
  }),
);

it.effect("owner automation authority cannot authorize ordinary thread or settings mutations", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const validator = makeValidator(snapshot, providers);
    const forged: AgentControlProposal = {
      proposalId: AgentControlProposalId.make("owner-non-automation"),
      requestId: AgentControlRequestId.make("owner-non-automation"),
      principal: {
        kind: "automation-owner",
        projectId,
        runtimeMode: "full-access",
        envMode: "local",
      },
      planVersion: 1,
      planDigest: "a".repeat(64),
      riskTags: [],
      promptSummary: null,
      status: "approved",
      createdAt: now,
      updatedAt: now,
      expiresAt: "2099-01-01T00:00:00.000Z",
      decidedAt: now,
      result: null,
      plan: { kind: "sendMessage", threadId: targetThreadId, text: "forged", delivery: "queue" },
    };
    assert.strictEqual(
      (yield* Effect.flip(validator.revalidateExecution(forged))).reason,
      "privilege-escalation",
    );
  }),
);

it.effect(
  "workspace submission and execution use authoritative preflight within the private project scope",
  () =>
    Effect.gen(function* () {
      const snapshot = yield* Ref.make(makeSnapshot());
      const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
      let validations = 0;
      const workspaces: typeof AgentControlWorkspaces.Service = {
        list: () => Effect.die("unused"),
        read: () => Effect.die("unused"),
        revalidate: (_plan, caller) =>
          Effect.sync(() => {
            assert.strictEqual(caller, callerThreadId);
            validations++;
          }),
      };
      const validator = makeValidator(
        snapshot,
        providers,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        workspaces,
      );
      const principal = yield* validator.validateSubmission({
        session,
        authority,
        plan: workspacePlan,
      });
      assert.strictEqual(principal.kind, "provider-session");
      assert.strictEqual(validations, 1);
      const crossProject = yield* Effect.flip(
        validator.validateSubmission({
          session,
          authority,
          plan: { ...workspacePlan, projectId: ProjectId.make("other-project") },
        }),
      );
      assert.strictEqual(crossProject.reason, "project-scope");
      assert.strictEqual(validations, 1);
      const unavailable = yield* Effect.flip(
        makeValidator(snapshot, providers).validateSubmission({
          session,
          authority,
          plan: workspacePlan,
        }),
      );
      assert.strictEqual(unavailable.reason, "project-scope");
    }),
);

const externalIntegration = (
  capabilities: AgentControlExternalIntegration["capabilities"],
): AgentControlExternalIntegration => ({
  integrationId: AgentControlIntegrationId.make("integration-control"),
  displayName: "External Codex",
  clientKind: "codex",
  projectScope: { kind: "selected", projectIds: [projectId] },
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

const approvedProposal = (
  principal: AgentControlProposal["principal"],
  plan: AgentControlProposal["plan"],
): AgentControlProposal => ({
  proposalId: AgentControlProposalId.make("proposal-external-control"),
  requestId: AgentControlRequestId.make("request-external-control"),
  principal,
  planVersion: 1,
  plan,
  planDigest: "d".repeat(64),
  riskTags: [],
  promptSummary: "External thread control",
  status: "approved",
  createdAt: now,
  updatedAt: now,
  expiresAt: "2099-01-01T00:00:00.000Z",
  decidedAt: now,
  result: null,
});

it.effect(
  "external thread control stays within grants, project scope, and captured target state",
  () =>
    Effect.gen(function* () {
      const C = AGENT_CONTROL_CAPABILITIES;
      const runningTarget = thread({
        id: targetThreadId,
        runtimeMode: "approval-required",
        envMode: "worktree",
        running: true,
      });
      const hiddenThreadId = ThreadId.make("thread-hidden");
      const hidden = {
        ...thread({ id: hiddenThreadId, runtimeMode: "approval-required", envMode: "worktree" }),
        projectId: ProjectId.make("project-hidden"),
      };
      const snapshot = yield* Ref.make<OrchestrationShellSnapshot>({
        ...makeSnapshot(undefined, runningTarget),
        threads: [runningTarget, hidden],
      });
      const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
      const integrationRef = yield* Ref.make(externalIntegration([C.externalControlThreads]));
      const validator = makeValidator(snapshot, providers, [], () => Ref.get(integrationRef));
      const submit = (
        plan: AgentControlProposal["plan"],
        integration?: AgentControlExternalIntegration,
      ) =>
        Effect.gen(function* () {
          return yield* validator.validateExternalSubmission({
            integration: integration ?? (yield* Ref.get(integrationRef)),
            plan,
          });
        });
      const interrupt = { kind: "interruptThread" as const, threadId: targetThreadId };

      const ungranted = yield* Effect.flip(submit(interrupt, externalIntegration([])));
      assert.strictEqual(ungranted.reason, "privilege-escalation");

      // An out-of-scope target is indistinguishable from a missing one.
      const outOfScope = yield* Effect.flip(submit({ ...interrupt, threadId: hiddenThreadId }));
      const missing = yield* Effect.flip(
        submit({ ...interrupt, threadId: ThreadId.make("thread-missing") }),
      );
      assert.deepStrictEqual(
        [outOfScope.reason, outOfScope.detail],
        [missing.reason, missing.detail],
      );

      const principal = yield* submit(interrupt);
      assert.strictEqual(principal.runtimeMode, "approval-required");
      assert.strictEqual(principal.envMode, "worktree");
      assert.deepStrictEqual(principal.targetSnapshots, [
        {
          threadId: targetThreadId,
          projectId,
          runtimeMode: "approval-required",
          envMode: "worktree",
          archived: false,
          activeTurnId: TurnId.make("turn-target"),
        },
      ]);

      const elevated = yield* Effect.flip(
        submit({ kind: "updateThread", threadId: targetThreadId, runtimeMode: "full-access" }),
      );
      assert.strictEqual(elevated.reason, "privilege-escalation");
      const goalReport = yield* Effect.flip(
        submit({ kind: "updateThread", threadId: targetThreadId, goalStatus: "complete" }),
      );
      assert.strictEqual(goalReport.reason, "project-scope");

      const proposal = approvedProposal(principal, interrupt);
      yield* validator.revalidateExecution(proposal);
      yield* Ref.update(snapshot, (current) => ({
        ...current,
        threads: current.threads.map((candidate) =>
          candidate.id === targetThreadId
            ? {
                ...candidate,
                session: { ...candidate.session!, activeTurnId: TurnId.make("next") },
              }
            : candidate,
        ),
      }));
      assert.strictEqual(
        (yield* Effect.flip(validator.revalidateExecution(proposal))).reason,
        "thread-stale",
      );
      yield* Ref.update(integrationRef, (current) => ({ ...current, capabilities: [] }));
      assert.strictEqual(
        (yield* Effect.flip(validator.revalidateExecution(proposal))).reason,
        "caller-stale",
      );
    }),
);

it.effect(
  "external thread control ceilings follow the full-access and shared-checkout grants",
  () =>
    Effect.gen(function* () {
      const C = AGENT_CONTROL_CAPABILITIES;
      const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
      const send = {
        kind: "sendMessage" as const,
        threadId: targetThreadId,
        text: "Continue.",
        delivery: "queue" as const,
      };
      const attempt = (
        target: Parameters<typeof thread>[0],
        capabilities: AgentControlExternalIntegration["capabilities"],
      ) =>
        Effect.gen(function* () {
          const snapshot = yield* Ref.make(makeSnapshot(undefined, thread(target)));
          return yield* Effect.exit(
            makeValidator(snapshot, providers).validateExternalSubmission({
              integration: externalIntegration(capabilities),
              plan: send,
            }),
          );
        });
      const autoTarget = { id: targetThreadId, runtimeMode: "auto", envMode: "worktree" } as const;
      const localTarget = {
        id: targetThreadId,
        runtimeMode: "approval-required",
        envMode: "local",
      } as const;

      const auto = yield* attempt(autoTarget, [C.externalControlThreads]);
      assert.isTrue(auto._tag === "Failure");
      const autoGranted = yield* attempt(autoTarget, [
        C.externalControlThreads,
        C.externalFullAccess,
      ]);
      assert.strictEqual(autoGranted._tag, "Success");

      const local = yield* Effect.flip(
        Effect.gen(function* () {
          const snapshot = yield* Ref.make(makeSnapshot(undefined, thread(localTarget)));
          return yield* makeValidator(snapshot, providers).validateExternalSubmission({
            integration: externalIntegration([C.externalControlThreads]),
            plan: send,
          });
        }),
      );
      assert.strictEqual(local.reason, "worktree-escalation");
      const localGranted = yield* attempt(localTarget, [
        C.externalControlThreads,
        C.externalSharedCheckout,
      ]);
      assert.strictEqual(localGranted._tag, "Success");
    }),
);

it.effect("external worktrees require a fresh grant, unchanged project and safe refs", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([]);
    const integration = externalIntegration([AGENT_CONTROL_CAPABILITIES.externalCreateWorktree]);
    const current = yield* Ref.make(integration);
    const validator = makeValidator(snapshot, providers, [], () => Ref.get(current));
    const plan = {
      kind: "createWorktree" as const,
      projectId,
      workspaceRoot: project.workspaceRoot,
      branch: "feature/demo",
      baseRef: "HEAD",
    };
    const submit = (overrides: Partial<typeof plan>) =>
      validator.validateExternalSubmission({ integration, plan: { ...plan, ...overrides } });
    assert.strictEqual(
      (yield* Effect.flip(submit({ projectId: ProjectId.make("hidden") }))).reason,
      "project-scope",
    );
    assert.strictEqual((yield* Effect.flip(submit({ branch: "--force" }))).reason, "invalid-plan");
    assert.strictEqual((yield* Effect.flip(submit({ baseRef: "-b" }))).reason, "invalid-plan");
    assert.strictEqual(
      (yield* Effect.flip(submit({ workspaceRoot: "/other" }))).reason,
      "project-unavailable",
    );
    const proposal = approvedProposal(yield* submit({}), plan);
    yield* validator.revalidateExecution(proposal);
    yield* Ref.update(current, (value) => ({ ...value, capabilities: [] }));
    assert.strictEqual(
      (yield* Effect.flip(validator.revalidateExecution(proposal))).reason,
      "caller-stale",
    );
  }),
);

it.effect("external workspace lifecycle requires its grant, project scope, and no caller", () =>
  Effect.gen(function* () {
    const C = AGENT_CONTROL_CAPABILITIES;
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const callers: Array<ThreadId | null> = [];
    const workspaces: typeof AgentControlWorkspaces.Service = {
      list: () => Effect.die("unused"),
      read: () => Effect.die("unused"),
      revalidate: (_plan, caller) => Effect.sync(() => void callers.push(caller)),
    };
    const integrationRef = yield* Ref.make(externalIntegration([C.externalManageWorkspaces]));
    const validator = makeValidator(
      snapshot,
      providers,
      [],
      () => Ref.get(integrationRef),
      undefined,
      undefined,
      undefined,
      workspaces,
    );

    const ungranted = yield* Effect.flip(
      validator.validateExternalSubmission({
        integration: externalIntegration([C.externalReadWorkspaces]),
        plan: workspacePlan,
      }),
    );
    assert.strictEqual(ungranted.reason, "privilege-escalation");
    const outOfScope = yield* Effect.flip(
      validator.validateExternalSubmission({
        integration: yield* Ref.get(integrationRef),
        plan: { ...workspacePlan, projectId: ProjectId.make("project-hidden") },
      }),
    );
    assert.strictEqual(outOfScope.reason, "project-scope");
    assert.deepStrictEqual(callers, []);

    const principal = yield* validator.validateExternalSubmission({
      integration: yield* Ref.get(integrationRef),
      plan: workspacePlan,
    });
    assert.strictEqual(principal.projectId, projectId);
    const proposal = approvedProposal(principal, workspacePlan);
    yield* validator.revalidateExecution(proposal);
    assert.deepStrictEqual(callers, [null, null]);

    yield* Ref.update(integrationRef, (current) => ({ ...current, capabilities: [] }));
    assert.strictEqual(
      (yield* Effect.flip(validator.revalidateExecution(proposal))).reason,
      "caller-stale",
    );
  }),
);

it.effect("starts a task's chat only for an open task of the entry's project", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const tasks = yield* Ref.make<Record<string, LocalTask>>({});
    const localTask = (taskId: string, overrides: Partial<LocalTask> = {}): LocalTask => ({
      taskId,
      revision: 3,
      title: "Fix the login loop",
      notes: "",
      priority: "normal",
      dueAt: null,
      projectId,
      links: [],
      files: [],
      state: "todo",
      createdAt: now,
      updatedAt: now,
      status: "todo",
      delegations: [],
      ...overrides,
    });
    yield* Ref.set(tasks, {
      open: localTask("open"),
      unassigned: localTask("unassigned", { projectId: null }),
      done: localTask("done", { state: "done", status: "done" }),
      elsewhere: localTask("elsewhere", { projectId: ProjectId.make("project-other") }),
    });
    const validator = makeAgentControlActionValidatorFromDeps({
      projections: {
        getShellSnapshot: () => Ref.get(snapshot),
      } as unknown as ProjectionSnapshotQueryShape,
      getProviders: Ref.get(providers),
      listRefs: () => Effect.die("unused"),
      localTasks: {
        get: (taskId) =>
          Ref.get(tasks).pipe(
            Effect.flatMap((all) =>
              all[taskId]
                ? Effect.succeed(all[taskId]!)
                : Effect.fail(
                    new LocalTaskError({ reason: "not-found", message: "Task not found." }),
                  ),
            ),
          ),
      },
    });
    const planFor = (localTaskId: string, extra: { readonly artifacts?: string[] } = {}) => ({
      kind: "createThreads" as const,
      entries: [
        {
          projectId,
          title: "Fix the login loop",
          prompt: "Fix the login loop",
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6", options: [] },
          runtimeMode: "approval-required" as const,
          envMode: "worktree" as const,
          localTaskId,
          ...extra,
        },
      ],
    });
    const principal = yield* validator.validateSubmission({
      session,
      authority,
      plan: planFor("open"),
    });
    // A task without a project joins the one its chat starts in.
    yield* validator.validateSubmission({ session, authority, plan: planFor("unassigned") });
    const refusals: ReadonlyArray<readonly [string, { readonly artifacts?: string[] }, string]> = [
      ["done", {}, "task-stale"],
      ["elsewhere", {}, "project-scope"],
      ["missing", {}, "task-unavailable"],
      ["open", { artifacts: ["render-1:thread-caller-page"] }, "invalid-plan"],
    ];
    for (const [taskId, extra, reason] of refusals) {
      const error = yield* Effect.flip(
        validator.validateSubmission({ session, authority, plan: planFor(taskId, extra) }),
      );
      assert.strictEqual(error.reason, reason, taskId);
    }

    // Completed before the approved start executes: it does not run.
    const proposal = approvedProposal(principal, planFor("open"));
    yield* validator.revalidateExecution(proposal);
    yield* Ref.update(tasks, (all) => ({
      ...all,
      open: localTask("open", { state: "done", status: "done" }),
    }));
    const stale = yield* Effect.flip(validator.revalidateExecution(proposal));
    assert.strictEqual(stale.reason, "task-stale");

    // Never from an external integration.
    const external = yield* Effect.flip(
      validator.validateExternalSubmission({
        integration: externalIntegration([AGENT_CONTROL_CAPABILITIES.externalCreateTask]),
        plan: planFor("unassigned"),
      }),
    );
    assert.strictEqual(external.reason, "privilege-escalation");
  }),
);

it.effect("deletes only the task revision the user approves, and only for a provider thread", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const revision = yield* Ref.make(4);
    const validator = makeAgentControlActionValidatorFromDeps({
      projections: {
        getShellSnapshot: () => Ref.get(snapshot),
      } as unknown as ProjectionSnapshotQueryShape,
      getProviders: Ref.get(providers),
      listRefs: () => Effect.die("unused"),
      localTasks: {
        get: (taskId) =>
          Ref.get(revision).pipe(
            Effect.map((current): LocalTask => ({
              taskId,
              revision: current,
              title: "Old idea",
              notes: "",
              priority: "normal",
              dueAt: null,
              // Tasks of another project are the node's own list too.
              projectId: ProjectId.make("project-other"),
              links: [],
              files: [],
              state: "todo",
              createdAt: now,
              updatedAt: now,
              status: "todo",
              delegations: [],
            })),
          ),
      },
    });
    const plan = {
      kind: "deleteLocalTask" as const,
      taskId: "task-old",
      expectedRevision: 4,
      title: "Old idea",
    };
    const principal = yield* validator.validateSubmission({ session, authority, plan });
    yield* validator.revalidateExecution(approvedProposal(principal, plan));
    yield* Ref.set(revision, 5);
    const changed = yield* Effect.flip(
      validator.revalidateExecution(approvedProposal(principal, plan)),
    );
    assert.strictEqual(changed.reason, "task-stale");
    const external = yield* Effect.flip(
      validator.validateExternalSubmission({
        integration: externalIntegration([AGENT_CONTROL_CAPABILITIES.externalCreateTask]),
        plan,
      }),
    );
    assert.strictEqual(external.reason, "privilege-escalation");
  }),
);

describe("pull request watches", () => {
  const watchValidator = (
    snapshot: Ref.Ref<OrchestrationShellSnapshot>,
    awaited: ReadonlySet<ThreadId> = new Set(),
  ) =>
    Effect.gen(function* () {
      const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
      return makeAgentControlActionValidatorFromDeps({
        projections: {
          getShellSnapshot: () => Ref.get(snapshot),
        } as unknown as ProjectionSnapshotQueryShape,
        getProviders: Ref.get(providers),
        listRefs: () => Effect.die("unused"),
        delegatedReturnPending: (threadId) => Effect.succeed(awaited.has(threadId)),
      });
    });
  const watch = (threadId: ThreadId, watching = true) => ({
    kind: "pullRequestWatch" as const,
    threadId,
    number: 34,
    watching,
  });

  it.effect("lets a chat watch a pull request for itself or a chat it may control", () =>
    Effect.gen(function* () {
      const validator = yield* watchValidator(yield* Ref.make(makeSnapshot()));
      const own = yield* validator.validateSubmission({
        session,
        authority,
        plan: watch(callerThreadId),
      });
      assert.strictEqual(own.kind, "provider-session");
      const other = yield* validator.validateSubmission({
        session,
        authority,
        plan: watch(targetThreadId),
      });
      yield* validator.revalidateExecution(approvedProposal(other, watch(targetThreadId)));
    }),
  );

  it.effect("keeps a watch inside the caller's project, privilege and isolation", () =>
    Effect.gen(function* () {
      const foreign = Schema.decodeUnknownSync(OrchestrationThreadShell)({
        ...thread({ id: targetThreadId, runtimeMode: "approval-required", envMode: "worktree" }),
        projectId: "project-other",
      });
      const outside = yield* Effect.flip(
        (yield* watchValidator(
          yield* Ref.make(makeSnapshot(undefined, foreign)),
        )).validateSubmission({ session, authority, plan: watch(targetThreadId) }),
      );
      assert.strictEqual(outside.reason, "project-scope");
      const privileged = yield* Effect.flip(
        (yield* watchValidator(
          yield* Ref.make(
            makeSnapshot(
              undefined,
              thread({ id: targetThreadId, runtimeMode: "full-access", envMode: "worktree" }),
            ),
          ),
        )).validateSubmission({ session, authority, plan: watch(targetThreadId) }),
      );
      assert.strictEqual(privileged.reason, "privilege-escalation");
      const shared = yield* Effect.flip(
        (yield* watchValidator(
          yield* Ref.make(
            makeSnapshot(
              undefined,
              thread({ id: targetThreadId, runtimeMode: "approval-required", envMode: "local" }),
            ),
          ),
        )).validateSubmission({ session, authority, plan: watch(targetThreadId) }),
      );
      assert.strictEqual(shared.reason, "worktree-escalation");
    }),
  );

  it.effect("starts no watch on an archived chat, but always lets one stop", () =>
    Effect.gen(function* () {
      const validator = yield* watchValidator(
        yield* Ref.make(
          makeSnapshot(
            undefined,
            thread({
              id: targetThreadId,
              runtimeMode: "approval-required",
              envMode: "worktree",
              archived: true,
            }),
          ),
        ),
      );
      const archived = yield* Effect.flip(
        validator.validateSubmission({ session, authority, plan: watch(targetThreadId) }),
      );
      assert.strictEqual(archived.reason, "thread-unavailable");
      yield* validator.validateSubmission({
        session,
        authority,
        plan: watch(targetThreadId, false),
      });
    }),
  );

  it.effect(
    "refuses a delegated chat whose result is awaited, as caller or target, and says to report it",
    () =>
      Effect.gen(function* () {
        const snapshot = yield* Ref.make(makeSnapshot());
        const callerAwaited = yield* Effect.flip(
          (yield* watchValidator(snapshot, new Set([callerThreadId]))).validateSubmission({
            session,
            authority,
            plan: watch(callerThreadId),
          }),
        );
        assert.strictEqual(callerAwaited.reason, "delegated-return-pending");
        assert.include(callerAwaited.detail, "Report the pull request in your result");
        const targetAwaited = yield* Effect.flip(
          (yield* watchValidator(snapshot, new Set([targetThreadId]))).validateSubmission({
            session,
            authority,
            plan: watch(targetThreadId),
          }),
        );
        assert.strictEqual(targetAwaited.reason, "delegated-return-pending");
        // Stopping is never refused, and the check runs again before execution.
        const awaited = yield* watchValidator(snapshot, new Set([callerThreadId]));
        yield* awaited.validateSubmission({
          session,
          authority,
          plan: watch(callerThreadId, false),
        });
        const principal = yield* (yield* watchValidator(snapshot)).validateSubmission({
          session,
          authority,
          plan: watch(callerThreadId),
        });
        const atExecution = yield* Effect.flip(
          awaited.revalidateExecution(approvedProposal(principal, watch(callerThreadId))),
        );
        assert.strictEqual(atExecution.reason, "delegated-return-pending");
      }),
  );

  it.effect("never lets a standalone integration watch a pull request", () =>
    Effect.gen(function* () {
      const validator = yield* watchValidator(yield* Ref.make(makeSnapshot()));
      const refused = yield* Effect.flip(
        validator.validateExternalSubmission({
          integration: externalIntegration([AGENT_CONTROL_CAPABILITIES.externalControlThreads]),
          plan: watch(targetThreadId),
        }),
      );
      assert.strictEqual(refused.reason, "privilege-escalation");
      const executed = yield* Effect.flip(
        validator.revalidateExecution(
          approvedProposal(
            {
              kind: "external-integration",
              integrationId: AgentControlIntegrationId.make("integration-control"),
              projectId,
              runtimeMode: "approval-required",
              envMode: "worktree",
            },
            watch(targetThreadId),
          ),
        ),
      );
      assert.strictEqual(executed.reason, "privilege-escalation");
    }),
  );
});

it.effect("refuses tasks past the person's delegation limits, with the batch's size", () =>
  Effect.gen(function* () {
    const snapshot = yield* Ref.make(makeSnapshot());
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const asked: Array<{ readonly callerThreadId: ThreadId; readonly newTasks: number }> = [];
    let refusal: string | null = null;
    const validator = makeAgentControlActionValidatorFromDeps({
      projections: {
        getShellSnapshot: () => Ref.get(snapshot),
      } as unknown as ProjectionSnapshotQueryShape,
      getProviders: Ref.get(providers),
      listRefs: () => Effect.die("unused"),
      delegationLimitRefusal: (input) => {
        asked.push(input);
        return Effect.succeed(refusal);
      },
    });
    const entry = {
      projectId,
      title: "Split the work",
      prompt: "Split the work",
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6", options: [] },
      runtimeMode: "approval-required" as const,
      envMode: "worktree" as const,
    };
    const plan = { kind: "createThreads" as const, entries: [entry, entry, entry] };

    const principal = yield* validator.validateSubmission({ session, authority, plan });
    yield* validator.revalidateExecution(approvedProposal(principal, plan));
    // Submission counts the whole batch; revalidation runs before each create of an executing
    // batch, whose earlier tasks already count, so it asks with none (the decider counts each).
    assert.deepStrictEqual(asked, [
      { callerThreadId, newTasks: 3 },
      { callerThreadId, newTasks: 0 },
    ]);

    refusal = "Delegation limit: this chat may not delegate.";
    const refused = yield* Effect.flip(validator.validateSubmission({ session, authority, plan }));
    assert.strictEqual(refused.reason, "delegation-limit");
    assert.strictEqual(refused.detail, refusal);
    const stale = yield* Effect.flip(
      validator.revalidateExecution(approvedProposal(principal, plan)),
    );
    assert.strictEqual(stale.reason, "delegation-limit");
  }),
);

describe("plans on linked nodes", () => {
  const node = {
    environmentId: EnvironmentId.make("env-mac-mini"),
    linkId: NodeLinkId.make("link-0123456789abcdef"),
    label: "Mac mini",
    agentWrites: "auto" as const,
  };
  const outbound: NodeLinkOutbound = {
    linkId: node.linkId,
    peerEnvironmentId: node.environmentId,
    peerLabel: node.label,
    role: "operator",
    agentWrites: "auto",
    createdAt: now,
  };
  const entry = {
    projectId: ProjectId.make("project-there"),
    title: "Split the work",
    prompt: "Split the work",
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6", options: [] },
    runtimeMode: "approval-required" as const,
    envMode: "worktree" as const,
  };
  const create = { kind: "createThreads" as const, node, entries: [entry, entry] };
  const send = {
    kind: "sendMessage" as const,
    node,
    threadId: ThreadId.make("thread-there"),
    text: "Go on",
    delivery: "queue" as const,
  };
  const principal: AgentControlProviderSessionPrincipal = {
    kind: "provider-session",
    threadId: callerThreadId,
    providerInstanceId,
    runtimeSessionId,
    turnId,
    originProjectId: projectId,
    originRuntimeMode: "approval-required",
    originEnvMode: "worktree",
    targetSnapshots: [],
  };
  const linkedValidator = (input: {
    readonly startedOverLink?: boolean;
    readonly refusal?: () => string | null;
    readonly asked?: Array<{ readonly callerThreadId: ThreadId; readonly newTasks: number }>;
  }) =>
    Effect.gen(function* () {
      const snapshot = yield* Ref.make(makeSnapshot());
      const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
      return makeValidator(
        snapshot,
        providers,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          // The linked send reads its target at submission only.
          nodeLinks: {
            outboundFor: () => Effect.succeed(outbound),
            withPeer: (_linkId, use) =>
              use(
                Object.assign(Object.create(null), {
                  "orchestration.getThreadShells": () =>
                    Effect.succeed({
                      snapshotSequence: 1,
                      remainingThreadIds: [],
                      threads: [
                        thread({
                          id: send.threadId,
                          runtimeMode: "approval-required",
                          envMode: "worktree",
                          running: true,
                        }),
                      ],
                    }),
                }),
              ),
          },
          startedOverLink: () => Effect.succeed(input.startedOverLink ?? false),
          delegationLimitRefusal: (request) => {
            input.asked?.push(request);
            return Effect.succeed(input.refusal?.() ?? null);
          },
        },
      );
    });

  it.effect("apply the caller's delegation limits, counting each create on the link", () =>
    Effect.gen(function* () {
      const asked: Array<{ readonly callerThreadId: ThreadId; readonly newTasks: number }> = [];
      let refusal: string | null = null;
      const validator = yield* linkedValidator({ asked, refusal: () => refusal });
      // Execution revalidates right before every create on the link: each counts one task.
      yield* validator.revalidateExecution(approvedProposal(principal, create));
      assert.deepStrictEqual(asked, [{ callerThreadId, newTasks: 1 }]);

      refusal = "Delegation limit: this chat may not delegate.";
      const refused = yield* Effect.flip(
        validator.validateSubmission({ session, authority, plan: create }),
      );
      assert.strictEqual(refused.reason, "delegation-limit");
      assert.strictEqual(refused.detail, refusal);
      // Submission counts the whole batch.
      assert.deepStrictEqual(asked.at(-1), { callerThreadId, newTasks: 2 });
      const stale = yield* Effect.flip(
        validator.revalidateExecution(approvedProposal(principal, create)),
      );
      assert.strictEqual(stale.reason, "delegation-limit");
    }),
  );

  it.effect(
    "requires approval for another hop and fences grants issued before linked work arrived",
    () =>
      Effect.gen(function* () {
        const validator = yield* linkedValidator({ startedOverLink: true });
        const submitted = yield* validator.validateSubmission({ session, authority, plan: send });
        assert.isTrue(submitted.linkedOrigin);
        assert.strictEqual(submitted.targetSnapshots?.[0]?.threadId, send.threadId);
        assert.isFalse(isRoutineAgentControlAction(submitted, send));
        yield* validator.revalidateExecution(approvedProposal(submitted, send));
        for (const plan of [create, send]) {
          const executed = yield* Effect.flip(
            validator.revalidateExecution(approvedProposal(principal, plan)),
          );
          assert.strictEqual(executed.detail, LINKED_ORIGIN_WRITE_REFUSAL);
        }
        // A chat started on this node acts on the link as before.
        const local = yield* linkedValidator({});
        yield* local.revalidateExecution(approvedProposal(principal, send));
      }),
  );
});

describe("worktree handoffs", () => {
  const handoff = (threadId: ThreadId) => ({
    kind: "worktreeHandoff" as const,
    threadId,
    branch: "feature/handoff",
    startFromOrigin: false,
    runSetupScript: true,
  });
  const handoffValidator = (awaited: ReadonlySet<ThreadId> = new Set()) =>
    Effect.gen(function* () {
      const snapshot = yield* Ref.make(
        makeSnapshot(
          thread({
            id: callerThreadId,
            runtimeMode: "approval-required",
            envMode: "local",
            running: true,
          }),
        ),
      );
      const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
      return makeAgentControlActionValidatorFromDeps({
        projections: {
          getShellSnapshot: () => Ref.get(snapshot),
        } as unknown as ProjectionSnapshotQueryShape,
        getProviders: Ref.get(providers),
        listRefs: () => Effect.die("unused"),
        delegatedReturnPending: (threadId) => Effect.succeed(awaited.has(threadId)),
      });
    });

  it.effect("moves only the calling chat, at submission and again before execution", () =>
    Effect.gen(function* () {
      const validator = yield* handoffValidator();
      const principal = yield* validator.validateSubmission({
        session,
        authority,
        plan: handoff(callerThreadId),
      });
      assert.strictEqual(principal.kind, "provider-session");
      yield* validator.revalidateExecution(approvedProposal(principal, handoff(callerThreadId)));
      const other = yield* Effect.flip(
        validator.validateSubmission({ session, authority, plan: handoff(targetThreadId) }),
      );
      assert.strictEqual(other.reason, "project-scope");
      const forged = yield* Effect.flip(
        validator.revalidateExecution(approvedProposal(principal, handoff(targetThreadId))),
      );
      assert.strictEqual(forged.reason, "project-scope");
      const badBase = yield* Effect.flip(
        validator.validateSubmission({
          session,
          authority,
          plan: { ...handoff(callerThreadId), baseRef: "--upload-pack=x" },
        }),
      );
      assert.strictEqual(badBase.reason, "invalid-plan");
    }),
  );

  it.effect("needs the exact active turn", () =>
    Effect.gen(function* () {
      const validator = yield* handoffValidator();
      const stale = yield* Effect.flip(
        validator.validateSubmission({
          session,
          authority: { ...authority, turnId: TurnId.make("turn-ended") },
          plan: handoff(callerThreadId),
        }),
      );
      assert.strictEqual(stale.reason, "caller-stale");
    }),
  );

  it.effect("refuses a delegated chat whose result is awaited", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        (yield* handoffValidator(new Set([callerThreadId]))).validateSubmission({
          session,
          authority,
          plan: handoff(callerThreadId),
        }),
      );
      assert.strictEqual(refused.reason, "delegated-return-pending");
      assert.include(refused.detail, "cannot move into a worktree");
    }),
  );

  it.effect("never lets a standalone integration move a chat", () =>
    Effect.gen(function* () {
      const validator = yield* handoffValidator();
      const refused = yield* Effect.flip(
        validator.validateExternalSubmission({
          integration: externalIntegration([AGENT_CONTROL_CAPABILITIES.externalManageWorkspaces]),
          plan: handoff(callerThreadId),
        }),
      );
      assert.strictEqual(refused.reason, "privilege-escalation");
      const executed = yield* Effect.flip(
        validator.revalidateExecution(
          approvedProposal(
            {
              kind: "external-integration",
              integrationId: AgentControlIntegrationId.make("integration-control"),
              projectId,
              runtimeMode: "approval-required",
              envMode: "worktree",
            },
            handoff(callerThreadId),
          ),
        ),
      );
      assert.strictEqual(executed.reason, "privilege-escalation");
    }),
  );
});

describe("pull request actions", () => {
  const merge = (threadId: ThreadId) => ({
    kind: "pullRequestAction" as const,
    threadId,
    pullRequest: { number: 12, url: null, title: "Ship it" },
    action: {
      kind: "merge" as const,
      method: "squash" as const,
      expectedHeadSha: "a".repeat(40),
      deleteBranch: false,
      stackLayersBelow: [],
    },
  });
  const pullRequestValidator = Effect.gen(function* () {
    const snapshot = yield* Ref.make(
      makeSnapshot(
        thread({
          id: callerThreadId,
          runtimeMode: "full-access",
          envMode: "worktree",
          running: true,
        }),
      ),
    );
    return makeAgentControlActionValidatorFromDeps({
      projections: {
        getShellSnapshot: () => Ref.get(snapshot),
      } as unknown as ProjectionSnapshotQueryShape,
      getProviders: Effect.succeed([provider]),
      listRefs: () => Effect.die("unused"),
    });
  });

  it.effect("act only for the calling chat, at submission and before execution", () =>
    Effect.gen(function* () {
      const validator = yield* pullRequestValidator;
      const principal = yield* validator.validateSubmission({
        session,
        authority,
        plan: merge(callerThreadId),
      });
      yield* validator.revalidateExecution(approvedProposal(principal, merge(callerThreadId)));
      const other = yield* Effect.flip(
        validator.validateSubmission({ session, authority, plan: merge(targetThreadId) }),
      );
      assert.strictEqual(other.reason, "project-scope");
      const forged = yield* Effect.flip(
        validator.revalidateExecution(approvedProposal(principal, merge(targetThreadId))),
      );
      assert.strictEqual(forged.reason, "project-scope");
    }),
  );

  it.effect("are never available to a standalone integration", () =>
    Effect.gen(function* () {
      const validator = yield* pullRequestValidator;
      const refused = yield* Effect.flip(
        validator.validateExternalSubmission({
          integration: externalIntegration([AGENT_CONTROL_CAPABILITIES.externalControlThreads]),
          plan: merge(callerThreadId),
        }),
      );
      assert.strictEqual(refused.reason, "privilege-escalation");
    }),
  );
});

it.effect("takes the owner's schedules without a project: a new chat each run, or one chat", () =>
  Effect.gen(function* () {
    const chatProjectId = ProjectId.make("chat-project-1");
    const chatThreadId = ThreadId.make("thread-chat");
    const chatProject = { ...project, id: chatProjectId, kind: "chat" as const };
    const chatThread = {
      ...thread({ id: chatThreadId, runtimeMode: "approval-required", envMode: "local" }),
      projectId: chatProjectId,
    };
    const snapshot = yield* Ref.make<OrchestrationShellSnapshot>({
      ...makeSnapshot(),
      projects: [project, chatProject],
      threads: [...makeSnapshot().threads, chatThread],
    });
    const providers = yield* Ref.make<ReadonlyArray<typeof provider>>([provider]);
    const chats = yield* Ref.make<{ available: boolean }>({ available: true });
    const validator = makeAgentControlActionValidatorFromDeps({
      projections: {
        getShellSnapshot: () => Ref.get(snapshot),
      } as unknown as ProjectionSnapshotQueryShape,
      getProviders: Ref.get(providers),
      listRefs: () => Effect.die("no branches without a project"),
      automations: {
        validateLifecyclePlan: () => Effect.void,
      } as unknown as AgentControlAutomationShape,
      chats: Ref.get(chats),
    });
    const execution = {
      projectId: AGENT_CONTROL_CHATS_AUTOMATION_PROJECT_ID,
      title: "Morning news",
      prompt: "Summarize the news.",
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5.6", options: [] },
      runtimeMode: "auto-accept-edits" as const,
      envMode: "local" as const,
    };
    const create = (
      overrides: Partial<typeof execution> & { target?: { kind: "thread"; threadId: ThreadId } },
    ) => ({
      kind: "createAutomation" as const,
      automationId: AgentControlAutomationId.make("automation-chats"),
      definition: {
        execution: { ...execution, ...overrides },
        schedule: { kind: "once" as const, runAt: "2099-01-01T00:00:00.000Z" },
        enabled: true,
      },
    });

    // A new chat each run: its own folder, so never a worktree.
    yield* validator.validateOwnerAutomation(create({}));
    const worktree = yield* Effect.flip(
      validator.validateOwnerAutomation(create({ envMode: "worktree" as never })),
    );
    assert.strictEqual(worktree.reason, "invalid-plan");
    // One chat: any open chat without a project, never a project's chat.
    yield* validator.validateOwnerAutomation(
      create({ target: { kind: "thread", threadId: chatThreadId } }),
    );
    const projectChat = yield* Effect.flip(
      validator.validateOwnerAutomation(
        create({ target: { kind: "thread", threadId: targetThreadId } }),
      ),
    );
    assert.strictEqual(projectChat.reason, "thread-unavailable");
    // While the node offers no chats, none can be scheduled.
    yield* Ref.set(chats, { available: false });
    const off = yield* Effect.flip(validator.validateOwnerAutomation(create({})));
    assert.strictEqual(off.reason, "project-unavailable");
  }),
);
