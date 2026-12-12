import { EnvironmentId, ProjectId } from "@ryco/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { hostedWebConnectionScopes } from "../../hostedHub/hostedConnectionScopes";
import type { ProjectCheckoutResolution } from "../../projectCheckouts.logic";
import { sourceControlReadAdmission } from "../../rpc/sourceControlReadAdmission";
import { usePullRequestCheckout } from "./usePullRequestCheckout";

const state = vi.hoisted(() => {
  const signal = () => {
    const listeners = new Set<() => void>();
    return {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      emit: () => Array.from(listeners).forEach((listener) => listener()),
      listeners,
    };
  };
  const session = signal();
  const workspace = signal();
  const registry = signal();
  const release = vi.fn();
  return {
    session,
    workspace,
    registry,
    release,
    retain: vi.fn(() => release),
    hosted: false,
    registered: false,
    shell: null as object | null,
    online: true,
    role: "owner",
    accountId: "account-a",
    machine: "remote",
  };
});

vi.mock("../../env", () => ({ isHostedHubMode: () => state.hosted }));
vi.mock("../../environments/primary", () => ({ getPrimaryKnownEnvironment: () => null }));
vi.mock("../../environments/runtime", () => {
  const connection = {
    knownEnvironment: { source: "hub-hosted" },
    shellSnapshotReadiness: { read: () => state.shell },
    sessionReadiness: { read: () => state.shell !== null, subscribe: state.session.subscribe },
  };
  return {
    readEnvironmentConnection: () => (state.registered ? connection : null),
    listEnvironmentConnections: () => (state.registered ? [connection] : []),
    subscribeEnvironmentConnections: state.registry.subscribe,
    getSavedEnvironmentRecord: () => null,
  };
});
vi.mock("../../platform/desktopWorkspace", () => ({
  subscribeDesktopWorkspaceState: state.workspace.subscribe,
  readDesktopWorkspaceState: () => ({
    status: "ready",
    accountId: state.accountId,
    machines: [state.machine, "other"].map((environmentId) => ({
      environmentId,
      nodeId: environmentId,
      canReadMetadata: true,
      canConnect: state.online,
      online: state.online,
      effectiveRole: state.online ? state.role : null,
    })),
  }),
  retainDesktopWorkspaceVcsScope: state.retain,
  retainDesktopWorkspaceInteractiveScope: state.retain,
}));
vi.mock("../../hostedHub/state", () => ({
  hostedHubStore: {
    getState: () => ({
      accountStatus: "authenticated",
      directoryStatus: "ready",
      browserStatus: "current",
      account: { id: state.accountId },
      session: { id: "session", activeSpaceId: "space" },
      nodes: [state.machine, "other"].map((environmentId) => ({
        environmentId,
        effectiveRole: state.role,
        presence: { online: state.online },
        revokedAt: null,
      })),
    }),
    subscribe: state.workspace.subscribe,
  },
  getHostedEnvironmentSessions: () => ({
    read: () =>
      state.registered
        ? {
            effectiveRole: state.role,
            transportStatus: "online",
            sessionStatus: "ready",
            generation: 1,
          }
        : undefined,
    subscribe: state.session.subscribe,
  }),
}));

const environmentId = EnvironmentId.make("remote");
const projectId = ProjectId.make("project");
const checkout: ProjectCheckoutResolution = {
  kind: "resolved",
  source: "url",
  option: {
    key: "checkout",
    environmentId,
    projectId,
    cwd: "/remote/project",
    environmentLabel: "Remote",
    customAvatarContentHash: null,
    isRepresentative: true,
    repositoryKey: "repo",
    name: "Repository",
  },
};

function Page({ selection }: { selection: ProjectCheckoutResolution | null }) {
  const result = usePullRequestCheckout(selection, "unknown");
  return (
    <output>{result?.kind === "unavailable" ? result.reason : (result?.kind ?? "all")}</output>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  hostedWebConnectionScopes.reset();
  state.accountId = "account-a";
  state.online = true;
  state.registered = false;
  state.role = "owner";
  state.shell = null;
  state.hosted = false;
});

it("holds just the selected Desktop checkout through registration, loss and reconnect", async () => {
  vi.stubGlobal("desktopBridge", { getDesktopWorkspaceState: vi.fn() });
  const view = await render(<Page selection={checkout} />);
  await expect.element(view.getByText("waiting")).toBeVisible();
  expect(state.retain).toHaveBeenCalledExactlyOnceWith(environmentId, "/remote/project");
  state.registered = true;
  state.registry.emit();
  expect(sourceControlReadAdmission(environmentId).key).toBeNull();
  state.shell = {};
  state.session.emit();
  await expect.element(view.getByText("resolved")).toBeVisible();
  const first = sourceControlReadAdmission(environmentId);
  state.shell = null;
  state.session.emit();
  await expect.element(view.getByText("waiting")).toBeVisible();
  state.shell = {};
  state.session.emit();
  await expect.element(view.getByText("resolved")).toBeVisible();
  expect(sourceControlReadAdmission(environmentId).key).not.toBe(first.key);
  expect(state.retain).toHaveBeenCalledTimes(1);
  state.accountId = "account-b";
  state.workspace.emit();
  expect(sourceControlReadAdmission(environmentId).scope).not.toBe(first.scope);
  state.role = "viewer";
  state.workspace.emit();
  await expect.element(view.getByText("missing")).toBeVisible();
  expect(sourceControlReadAdmission(environmentId).scope).toBeNull();
  expect(state.release).toHaveBeenCalledOnce();
  state.online = false;
  state.workspace.emit();
  await expect.element(view.getByText("offline")).toBeVisible();
  await view.unmount();
  expect(
    state.session.listeners.size + state.registry.listeners.size + state.workspace.listeners.size,
  ).toBe(0);
});

it("holds a named hosted node until the checkout arrives and releases it in All repositories", async () => {
  state.hosted = true;
  const view = await render(
    <Page
      selection={{
        kind: "unavailable",
        reason: "missing",
        requested: { env: environmentId, project: projectId },
      }}
    />,
  );
  await expect.element(view.getByText("waiting")).toBeVisible();
  expect(hostedWebConnectionScopes.list()).toMatchObject([
    { environmentId, scope: { type: "interactive" } },
  ]);
  state.registered = true;
  state.session.emit();
  expect(sourceControlReadAdmission(environmentId).key).not.toBeNull();
  await expect.element(view.getByText("waiting")).toBeVisible();
  expect(hostedWebConnectionScopes.list()).toMatchObject([
    { environmentId, scope: { type: "interactive" } },
  ]);
  await view.rerender(<Page selection={checkout} />);
  expect(hostedWebConnectionScopes.list()).toMatchObject([
    { environmentId, scope: { type: "vcs-status", cwd: "/remote/project" } },
  ]);
  await view.rerender(<Page selection={null} />);
  expect(hostedWebConnectionScopes.list()).toHaveLength(0);
  await view.unmount();
});
