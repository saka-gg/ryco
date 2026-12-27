import {
  AGENT_CONTROL_DEVICE_ACTION_KINDS,
  type AgentControlActionPlan,
  type AgentControlDevicePlanTarget,
  type AgentControlPrincipal,
  AgentControlIntegrationId,
  DeviceUdid,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  type RuntimeMode,
  ThreadId,
} from "@ryco/contracts";
import { describe, expect, it } from "vitest";

import { isRoutineAgentControlAction } from "./routineActions.ts";

const threadId = ThreadId.make("thread-caller");
const projectId = ProjectId.make("project-1");
const providerInstanceId = ProviderInstanceId.make("claudeAgent");

const target: AgentControlDevicePlanTarget = {
  threadId,
  projectId,
  expectedProjectUpdatedAt: IsoDateTime.make("2026-11-09T00:00:00.000Z"),
  providerInstanceId,
  udid: DeviceUdid.make("SIM-1"),
  expectedThreadDeviceVersion: 0,
  expectedAttachedDeviceUdid: null,
  expectedDeviceState: "shutdown",
  expectedDeviceBootSource: "ryco",
  expectedRecording: false,
  executionSummary: "Boot simulator or emulator SIM-1",
  riskClass: "device-lifecycle",
};

const session = (originRuntimeMode?: RuntimeMode): AgentControlPrincipal => ({
  kind: "provider-session",
  threadId,
  providerInstanceId,
  originProjectId: projectId,
  ...(originRuntimeMode === undefined ? {} : { originRuntimeMode }),
  originEnvMode: "worktree",
});

const plan = (kind: AgentControlActionPlan["kind"]) =>
  ({ kind, ...target }) as AgentControlActionPlan;

describe("routine device control", () => {
  it("runs every device change without approval only for a full-access chat", () => {
    for (const kind of AGENT_CONTROL_DEVICE_ACTION_KINDS) {
      expect(isRoutineAgentControlAction(session("full-access"), plan(kind))).toBe(true);
      for (const mode of ["approval-required", "auto-accept-edits", "auto"] as const) {
        expect(isRoutineAgentControlAction(session(mode), plan(kind))).toBe(false);
      }
      // A principal without recorded privilege evidence never runs unattended.
      expect(isRoutineAgentControlAction(session(), plan(kind))).toBe(false);
    }
  });

  it("never lets the agent grant itself the per-task input consent", () => {
    expect(isRoutineAgentControlAction(session("full-access"), plan("deviceControlConsent"))).toBe(
      false,
    );
  });

  it("never lets the agent grant itself consent to type in a terminal the user opened", () => {
    const consent: AgentControlActionPlan = {
      kind: "terminalControlConsent",
      threadId,
      projectId,
      providerInstanceId,
      terminalId: "default",
    };
    for (const mode of ["full-access", "approval-required", "auto-accept-edits", "auto"] as const) {
      expect(isRoutineAgentControlAction(session(mode), consent)).toBe(false);
    }
  });

  it("always asks the user before a pull request action, in every runtime mode", () => {
    const actions: ReadonlyArray<
      Extract<AgentControlActionPlan, { kind: "pullRequestAction" }>["action"]
    > = [
      { kind: "comment", body: "Thanks" },
      { kind: "rerunChecks", runs: [{ runId: "1", workflowName: "CI", failedJobs: ["test"] }] },
      {
        kind: "merge",
        method: "squash",
        expectedHeadSha: "a".repeat(40),
        deleteBranch: false,
        stackLayersBelow: [11],
      },
      {
        kind: "mergeChain",
        method: "squash",
        deleteBranch: false,
        pullRequests: [11, 12].map((number) => ({
          number,
          url: null,
          title: null,
          headRefName: `part-${number}`,
          baseRefName: number === 11 ? "main" : "part-11",
          expectedHeadSha: "a".repeat(40),
        })),
      },
    ];
    for (const action of actions) {
      for (const mode of [
        "full-access",
        "approval-required",
        "auto-accept-edits",
        "auto",
      ] as const) {
        expect(
          isRoutineAgentControlAction(session(mode), {
            kind: "pullRequestAction",
            threadId,
            pullRequest: { number: 12, url: null, title: null },
            action,
          }),
        ).toBe(false);
      }
    }
  });

  it("never auto-approves for a separately paired integration", () => {
    expect(
      isRoutineAgentControlAction(
        {
          kind: "external-integration",
          integrationId: AgentControlIntegrationId.make("integration-1"),
          projectId,
          runtimeMode: "full-access",
          envMode: "worktree",
        },
        plan("deviceBoot"),
      ),
    ).toBe(false);
  });
});

describe("routine connected app changes", () => {
  const app = (routine: boolean): AgentControlPrincipal => ({
    kind: "external-integration",
    integrationId: AgentControlIntegrationId.make("app-1"),
    hubConnectionId: `hac_${"a".repeat(22)}`,
    ...(routine ? { routine: true as const } : {}),
  });
  const update = (
    change: Omit<Extract<AgentControlActionPlan, { kind: "updateThread" }>, "kind" | "threadId">,
  ): AgentControlActionPlan => ({ kind: "updateThread", threadId, ...change });

  it("names and files a thread at once only when the app and the node both say so", () => {
    for (const plan of [update({ title: "Renamed" }), update({ archived: true })]) {
      expect(isRoutineAgentControlAction(app(true), plan)).toBe(true);
      expect(isRoutineAgentControlAction(app(false), plan)).toBe(false);
    }
  });

  it("asks before an update that starts work or changes what a turn may do", () => {
    for (const plan of [
      update({ title: "Renamed", persistentGoal: "Ship it" }),
      update({ goalStatus: "complete" }),
      update({ runtimeMode: "full-access" }),
      update({ interactionMode: "default" }),
    ])
      expect(isRoutineAgentControlAction(app(true), plan)).toBe(false);
  });
});
