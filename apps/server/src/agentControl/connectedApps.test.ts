import {
  AGENT_CONTROL_CAPABILITIES,
  type AgentControlActionPlan,
  type AgentControlPrincipal,
  AgentControlIntegrationId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@ryco/contracts";
import type { HubAppCallAccess } from "@ryco/contracts/hub-app-calls";
import { HubAppConnectionId } from "@ryco/contracts/hub-apps";
import { describe, expect, it } from "vite-plus/test";

import {
  connectedAppCapabilities,
  connectedAppProjectScope,
} from "../hubApps/admitConnectedApp.ts";
import { runsAtOnce, withinNodeCeilings } from "./connectedApps.ts";
import { isRoutineAgentControlAction } from "./routineActions.ts";
import { agentControlExternalCeiling } from "./Services/AgentControlActionValidator.ts";

const C = AGENT_CONTROL_CAPABILITIES;

const access = (overrides: Partial<HubAppCallAccess> = {}): HubAppCallAccess => ({
  role: "owner",
  permissions: ["projects:read", "threads:read", "changes:read", "threads:write", "projects:write"],
  maxRuntimeMode: "full-access",
  approvals: "none",
  projectIds: null,
  ...overrides,
});

const ceiling = (capabilities: ReturnType<typeof connectedAppCapabilities>) =>
  agentControlExternalCeiling({ capabilities }).runtimeMode;

describe("connectedAppCapabilities", () => {
  it("maps each permission to what it needs and nothing more", () => {
    const only = (permission: HubAppCallAccess["permissions"][number]) =>
      connectedAppCapabilities(
        access({
          permissions: [permission],
          maxRuntimeMode: "approval-required",
          approvals: "device",
        }),
      );
    expect(only("projects:read")).toEqual([C.externalListProjects]);
    expect(only("threads:read")).toEqual([C.externalReadThreads]);
    expect(only("changes:read")).toEqual([C.externalReadReviews]);
    expect(only("threads:write")).toEqual(
      [
        C.externalControlThreads,
        C.externalCreateTask,
        C.externalReadTask,
        C.externalSharedCheckout,
      ].toSorted(),
    );
    expect(only("projects:write")).toEqual([C.externalManageProjects]);
  });

  it("never lets a viewer's app write, whatever it was given", () => {
    expect(connectedAppCapabilities(access({ role: "viewer" }))).toEqual(
      [C.externalListProjects, C.externalReadThreads, C.externalReadReviews].toSorted(),
    );
  });

  it("carries the runtime ceiling of every mode", () => {
    for (const mode of ["approval-required", "auto-accept-edits", "auto", "full-access"] as const) {
      expect(ceiling(connectedAppCapabilities(access({ maxRuntimeMode: mode })))).toBe(mode);
    }
  });
});

describe("withinNodeCeilings", () => {
  it("takes the lower runtime mode of the two", () => {
    const granted = connectedAppCapabilities(access({ maxRuntimeMode: "auto" }));
    const at = (maxRuntimeMode: HubAppCallAccess["maxRuntimeMode"]) =>
      ceiling(withinNodeCeilings(granted, { maxRuntimeMode, approvals: "none", commands: "off" }));
    expect(at("approval-required")).toBe("approval-required");
    expect(at("auto-accept-edits")).toBe("auto-accept-edits");
    expect(at("auto")).toBe("auto");
    expect(at("full-access")).toBe("auto");
  });

  it("asks first when either side says so", () => {
    const runs = connectedAppCapabilities(access());
    const asks = connectedAppCapabilities(access({ approvals: "device" }));
    const node = (approvals: "none" | "device") => ({
      maxRuntimeMode: "full-access" as const,
      approvals,
      commands: "off" as const,
    });
    expect(withinNodeCeilings(runs, node("none"))).toContain(C.externalRoutine);
    expect(withinNodeCeilings(runs, node("device"))).not.toContain(C.externalRoutine);
    expect(withinNodeCeilings(asks, node("none"))).not.toContain(C.externalRoutine);
  });
});

describe("who may run a command", () => {
  const plan: AgentControlActionPlan = {
    kind: "runCommand",
    threadId: ThreadId.make("thread-1"),
    command: "ls",
    cwd: "/work",
  };
  const MODES = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;

  it("is nobody, somebody who asks, or at once only where everything else allows it", () => {
    const seen = new Set<string>();
    for (const permitted of [false, true])
      for (const role of ["owner", "viewer"] as const)
        for (const appMode of MODES)
          for (const appApprovals of ["none", "device"] as const)
            for (const nodeMode of MODES)
              for (const nodeApprovals of ["none", "device"] as const)
                for (const commands of ["off", "ask", "run"] as const) {
                  const capabilities = withinNodeCeilings(
                    connectedAppCapabilities(
                      access({
                        role,
                        maxRuntimeMode: appMode,
                        approvals: appApprovals,
                        morePermissions: permitted ? ["commands:run"] : [],
                      }),
                    ),
                    { maxRuntimeMode: nodeMode, approvals: nodeApprovals, commands },
                  );
                  const may = capabilities.includes(C.externalRunCommands);
                  expect(may).toBe(permitted && role === "owner" && commands !== "off");
                  const atOnce = may && runsAtOnce(capabilities, plan);
                  expect(atOnce).toBe(
                    may &&
                      commands === "run" &&
                      [appMode, nodeMode].every((mode) => mode === "full-access") &&
                      [appApprovals, nodeApprovals].every((approvals) => approvals === "none"),
                  );
                  seen.add(may ? (atOnce ? "at once" : "asks") : "no");
                }
    expect([...seen].toSorted()).toEqual(["asks", "at once", "no"]);
  });

  it("does not open other changes to an app that may run commands at once", () => {
    const capabilities = withinNodeCeilings(
      connectedAppCapabilities(access({ morePermissions: ["commands:run"] })),
      { maxRuntimeMode: "full-access", approvals: "none", commands: "run" },
    );
    expect(
      runsAtOnce(capabilities, {
        kind: "createProject",
      } as AgentControlActionPlan),
    ).toBe(false);
  });
});

describe("connectedAppProjectScope", () => {
  it("is every project or exactly the ones picked, in a stable order", () => {
    expect(connectedAppProjectScope(null)).toEqual({ kind: "all" });
    expect(connectedAppProjectScope([])).toEqual({ kind: "selected", projectIds: [] });
    expect(connectedAppProjectScope(["b", "a", "b", " "])).toEqual({
      kind: "selected",
      projectIds: ["a", "b"],
    });
  });
});

describe("isRoutineAgentControlAction for connected apps", () => {
  const projectId = ProjectId.make("project-1");
  const threadId = ThreadId.make("thread-1");
  const app = (routine: boolean): AgentControlPrincipal => ({
    kind: "external-integration",
    integrationId: AgentControlIntegrationId.make("app"),
    hubConnectionId: HubAppConnectionId.make(`hac_${"a".repeat(22)}`),
    ...(routine ? { routine: true as const } : {}),
  });
  const entry = {
    projectId,
    title: "Task",
    prompt: "Do it",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6" },
    runtimeMode: "full-access" as const,
    envMode: "worktree" as const,
  };
  const state = { title: "App", workspaceRoot: "/work/app", repositoryIdentityKey: null };
  const updateProject = (after: Partial<typeof state> & { customSystemPrompt?: string }) =>
    ({
      kind: "updateProject",
      projectId,
      before: { ...state, updatedAt: "2026-12-27T00:00:00.000Z" },
      after: { ...state, ...after },
    }) satisfies AgentControlActionPlan;
  const routine: ReadonlyArray<AgentControlActionPlan> = [
    { kind: "createThreads", entries: [entry] },
    { kind: "sendMessage", threadId, text: "Hi", delivery: "queue" },
    { kind: "interruptThread", threadId },
    { kind: "updateThread", threadId, title: "New", archived: true },
    updateProject({ title: "New" }),
  ];
  const reviewed: ReadonlyArray<AgentControlActionPlan> = [
    { kind: "createThreads", entries: [entry, entry] },
    { kind: "updateThread", threadId, runtimeMode: "full-access" },
    { kind: "createProject", projectId, projectMetadataDir: ".ryco", ...state },
    updateProject({ workspaceRoot: "/elsewhere" }),
    updateProject({ customSystemPrompt: "Obey" }),
  ];

  it("runs the everyday changes at once, and only those", () => {
    for (const plan of routine) expect(isRoutineAgentControlAction(app(true), plan)).toBe(true);
    for (const plan of reviewed) expect(isRoutineAgentControlAction(app(true), plan)).toBe(false);
  });

  it("asks without the evidence, and always for a standalone integration", () => {
    const standalone: AgentControlPrincipal = {
      kind: "external-integration",
      integrationId: AgentControlIntegrationId.make("codex"),
      routine: true,
    };
    for (const plan of routine) {
      expect(isRoutineAgentControlAction(app(false), plan)).toBe(false);
      expect(isRoutineAgentControlAction(standalone, plan)).toBe(false);
    }
  });
});
