import {
  CONTINUE_ELSEWHERE_COPY,
  listContinueElsewhereTargets,
} from "@ryco/client-runtime/state/threads/continueElsewhere";
import type { EnvironmentId, ProjectId, RepositoryIdentity } from "@ryco/contracts";
import { ProviderDriverKind, ProviderInstanceId } from "@ryco/contracts/provider-instance";
import { describe, expect, it } from "vite-plus/test";

import {
  buildContinueElsewhereCandidates,
  continueElsewhereMachineAccess,
  type ContinueElsewhereMachine,
  type ContinueElsewhereMachineConfig,
  type ContinueElsewhereProjectSource,
} from "./continueElsewhereCandidatesModel";

const LAPTOP = "env-laptop" as EnvironmentId;
const STUDIO = "env-studio" as EnvironmentId;
const HUB = "env-hub" as EnvironmentId;
const OLD = "env-old" as EnvironmentId;

const repositoryIdentity: RepositoryIdentity = {
  canonicalKey: "github.com/ada/app",
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: "git@github.com:ada/app.git" },
  rootPath: "/Users/ada/Code/app",
  remotes: [],
};

function config(
  capabilities: ContinueElsewhereMachineConfig["environment"]["capabilities"],
): ContinueElsewhereMachineConfig {
  return {
    environment: { capabilities },
    providers: [
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        displayName: "Codex",
      },
    ],
  };
}

const MOVES = config({
  threadForkCarried: true,
  threadForkCarriedWorkspace: true,
  projectCopy: true,
});

const project = (environmentId: string): ContinueElsewhereProjectSource => ({
  id: `project-${environmentId}` as ProjectId,
  cwd: "/Users/ada/Code/app",
  repositoryIdentity,
});

describe("continueElsewhereMachineAccess", () => {
  it("reads a direct pairing by its role and connection, a Hub machine by its session", () => {
    const machine = (overrides: Partial<ContinueElsewhereMachine>): ContinueElsewhereMachine => ({
      environmentId: STUDIO,
      label: "Studio",
      connectionState: "connected",
      role: "owner",
      ...overrides,
    });
    expect(continueElsewhereMachineAccess(machine({}), null)).toEqual({
      hosted: false,
      role: "owner",
      phase: "connected",
    });
    // A pairing that is not the owner's is a viewer to the node.
    expect(continueElsewhereMachineAccess(machine({ role: "client" }), null)).toMatchObject({
      role: "viewer",
    });
    expect(
      continueElsewhereMachineAccess(machine({ connectionState: "reconnecting" }), null),
    ).toMatchObject({ phase: "connecting" });
    expect(continueElsewhereMachineAccess(machine({}), { allowed: false })).toEqual({
      hosted: true,
      allowed: false,
    });
  });
});

describe("buildContinueElsewhereCandidates", () => {
  const candidates = buildContinueElsewhereCandidates({
    machines: [
      { environmentId: LAPTOP, label: "Laptop", connectionState: "connected", role: "owner" },
      { environmentId: STUDIO, label: "Studio", connectionState: "connected", role: "owner" },
      { environmentId: HUB, label: "Hub mini", connectionState: "offline", role: "owner" },
      { environmentId: OLD, label: "Old box", connectionState: "connected", role: "owner" },
    ],
    configs: new Map([
      [LAPTOP, MOVES],
      [STUDIO, MOVES],
      [HUB, MOVES],
      [OLD, config({ threadForkCarried: true })],
    ]),
    projectsOf: (environmentId) => [project(environmentId)],
    hubAccessOf: (environmentId) => (environmentId === HUB ? { allowed: false } : null),
  });

  it("describes each machine as the shared target rule reads it", () => {
    const studio = candidates.find((candidate) => candidate.environmentId === STUDIO);
    expect(studio).toMatchObject({
      label: "Studio",
      connected: true,
      supported: true,
      workspaceSupported: true,
      providers: [{ instanceId: "codex", driver: "codex", enabled: true, label: "Codex" }],
      projects: [{ id: "project-env-studio", repositoryIdentity, isChat: false }],
    });
    expect(candidates.find((candidate) => candidate.environmentId === HUB)?.connected).toBe(false);
  });

  it("lets only a connected, current machine with the project take the thread", () => {
    const targets = listContinueElsewhereTargets({
      sourceEnvironmentId: LAPTOP,
      source: {
        projectId: project("env-laptop").id,
        cwd: "/Users/ada/Code/app",
        repositoryIdentity,
      },
      driver: "codex",
      candidates,
    });
    expect(
      targets.map((target) => [target.label, target.enabled, target.disabledReason ?? null]),
    ).toEqual([
      ["Studio", true, null],
      ["Hub mini", false, CONTINUE_ELSEWHERE_COPY.target.offline],
      ["Old box", false, CONTINUE_ELSEWHERE_COPY.target.outdated("Old box")],
    ]);
  });
});
