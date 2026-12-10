import { resolveChatsAvailability } from "@ryco/client-runtime/state/composer";
import type { CarriedForkTargetAccess } from "@ryco/client-runtime/state/threads/carriedFork";
import type { ContinueElsewhereCandidate } from "@ryco/client-runtime/state/threads/continueElsewhere";
import {
  carriedForkProvidersOf,
  type ContinueElsewhereServerFacts,
} from "@ryco/client-runtime/state/threads/continueElsewhereView";
import type {
  EnvironmentId,
  NodeSessionRole,
  ProjectId,
  RepositoryIdentity,
} from "@ryco/contracts";
import { isChatProject, type ProjectKindCarrier } from "@ryco/shared/projectKind";

/**
 * The phone's view of the machines a thread can move to ("Continue on another computer"), from
 * its own stores: each machine's connection, role, capabilities, providers and projects. Which of
 * them can take the thread, and why not, is the shared rule (`listContinueElsewhereTargets`).
 */

/** One machine as the phone's environment rows describe it (`useHomeEnvironments`). */
export interface ContinueElsewhereMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connectionState: "connected" | "reconnecting" | "offline" | "read-only";
  readonly role?: NodeSessionRole | undefined;
}

/** What a machine's server config says that a move reads (a `ServerConfig` is one). */
export type ContinueElsewhereMachineConfig = ContinueElsewhereServerFacts &
  NonNullable<Parameters<typeof carriedForkProvidersOf>[0]> &
  NonNullable<Parameters<typeof resolveChatsAvailability>[0]>;

export interface ContinueElsewhereProjectSource extends ProjectKindCarrier {
  readonly id: ProjectId;
  readonly cwd: string;
  readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
}

/**
 * How this phone may run `threads.forkCarried` on a machine: a Hub machine by its own session's
 * hosted capability; a directly paired one by its role there (a pairing that is not the owner's
 * is a viewer to it) and its connection.
 */
export function continueElsewhereMachineAccess(
  machine: ContinueElsewhereMachine,
  hub: { readonly allowed: boolean } | null,
): CarriedForkTargetAccess {
  if (hub !== null) return { hosted: true, allowed: hub.allowed };
  return {
    hosted: false,
    role: machine.role === undefined ? null : machine.role === "client" ? "viewer" : machine.role,
    phase:
      machine.connectionState === "connected" || machine.connectionState === "read-only"
        ? "connected"
        : machine.connectionState === "reconnecting"
          ? "connecting"
          : "disconnected",
  };
}

export function buildContinueElsewhereCandidates(input: {
  readonly machines: ReadonlyArray<ContinueElsewhereMachine>;
  readonly configs: ReadonlyMap<EnvironmentId, ContinueElsewhereMachineConfig>;
  readonly projectsOf: (
    environmentId: EnvironmentId,
  ) => ReadonlyArray<ContinueElsewhereProjectSource>;
  /** A Hub machine's hosted capability for `threads.forkCarried`; null for a direct one. */
  readonly hubAccessOf: (environmentId: EnvironmentId) => { readonly allowed: boolean } | null;
}): ReadonlyArray<ContinueElsewhereCandidate> {
  return input.machines.map((machine): ContinueElsewhereCandidate => {
    const config = input.configs.get(machine.environmentId) ?? null;
    const capabilities = config?.environment.capabilities;
    const access = continueElsewhereMachineAccess(
      machine,
      input.hubAccessOf(machine.environmentId),
    );
    return {
      environmentId: machine.environmentId,
      label: machine.label,
      access,
      connected: access.hosted ? access.allowed : access.phase === "connected",
      supported: capabilities?.threadForkCarried === true,
      workspaceSupported:
        capabilities?.threadForkCarriedWorkspace === true && capabilities?.projectCopy === true,
      chatsAvailable: resolveChatsAvailability(config).available,
      providers: carriedForkProvidersOf(config),
      projects: input.projectsOf(machine.environmentId).map((project) => ({
        id: project.id,
        cwd: project.cwd,
        repositoryIdentity: project.repositoryIdentity ?? null,
        isChat: isChatProject(project),
      })),
    };
  });
}
