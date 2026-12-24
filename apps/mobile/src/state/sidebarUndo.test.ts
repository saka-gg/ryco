import { beforeEach, expect, it, vi } from "vite-plus/test";
import { CommandId, EnvironmentId, ThreadId } from "@ryco/contracts";
const state = vi.hoisted(() => ({
  generation: {} as object | null,
  thread: { title: "Synthetic", projectId: "project" } as object | null,
  project: {} as object | null,
  role: "owner",
  sessionStatus: "ready",
  transportStatus: "online",
  prepared: true,
  sessionReady: true,
  source: "hub-hosted",
  directRole: "client",
  undoSupported: true,
  dispatchCommand: vi.fn(async () => undefined),
}));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("../connection/environmentApi", () => ({
  readEnvironmentApi: () => ({ orchestration: { dispatchCommand: state.dispatchCommand } }),
}));
vi.mock("../runtime/bootstrap", () => ({
  createMobileConnectionRegistry: () => ({
    catalog: { getRuntime: () => ({ role: state.directRole }) },
    driver: {
      supervisor: {
        read: () => ({
          knownEnvironment: { source: state.source },
          shellSnapshotReadiness: { read: () => state.generation },
          sessionReadiness: { read: () => state.sessionReady },
        }),
      },
    },
  }),
}));
vi.mock("@ryco/mobile-core/connection/hostedConnectionCoordinator", () => ({
  getMobileHostedConnectionCoordinator: () => ({
    read: () => ({
      effectiveRole: state.role,
      sessionStatus: state.sessionStatus,
      transportStatus: state.transportStatus,
      attemptPrepared: state.prepared,
      sessionEstablished: true,
    }),
  }),
}));
vi.mock("./environmentServerConfigs", () => ({
  readEnvironmentServerConfig: () => ({
    environment: { capabilities: { threadSidebarUndo: state.undoSupported } },
  }),
}));
vi.mock("./threadsRuntime", () => ({
  useStore: { getState: () => ({}) },
  selectSidebarThreadSummaryByRef: () => state.thread,
  selectProjectByRef: () => state.project,
}));
vi.mock("../lib/ids", () => ({ newCommandId: () => "command" }));
import { readMobileSidebarUndoContext, sidebarUndo } from "./sidebarUndo";
const target = {
  environmentId: EnvironmentId.make("synthetic-node"),
  threadId: ThreadId.make("synthetic-thread"),
};
beforeEach(() => {
  state.generation = {};
  state.thread = { title: "Synthetic", projectId: "project" };
  state.project = {};
  state.role = "owner";
  state.sessionStatus = "ready";
  state.transportStatus = "online";
  state.prepared = true;
  state.sessionReady = true;
  state.source = "hub-hosted";
  state.directRole = "client";
  state.undoSupported = true;
  state.dispatchCommand.mockClear();
});
const settle = {
  type: "thread.settle" as const,
  threadId: target.threadId,
  commandId: CommandId.make("settle"),
};
it.each(["manual", "hub-hosted"])(
  "settles on the current %s session without requiring Undo",
  async (source) => {
    state.source = source;
    state.undoSupported = false;
    if (source === "manual") state.directRole = "owner";
    else state.role = "operator";
    await sidebarUndo.dispatch(target, settle);
    expect(state.dispatchCommand).toHaveBeenCalledExactlyOnceWith(settle);
  },
);
it("blocks a standalone direct viewer before sending a command", async () => {
  state.source = "manual";
  await expect(sidebarUndo.dispatch(target, settle)).rejects.toThrow("owning node");
  expect(state.dispatchCommand).not.toHaveBeenCalled();
});
it.each(["owner", "operator"])("uses shared %s authorization for a ready owning node", (role) => {
  state.role = role;
  expect(readMobileSidebarUndoContext(target)?.generation).toBe(state.generation);
});
it.each([
  "viewer",
  "replaying",
  "delivery-unknown",
  "connecting",
  "attempt",
  "session",
  "shell",
  "thread",
  "project",
])("refuses %s rather than using retained native state as mutation authority", (reason) => {
  if (reason === "viewer") state.role = reason;
  if (reason === "replaying" || reason === "delivery-unknown") state.sessionStatus = reason;
  if (reason === "connecting") state.transportStatus = reason;
  if (reason === "attempt") state.prepared = false;
  if (reason === "session") state.sessionReady = false;
  if (reason === "shell") state.generation = null;
  if (reason === "thread") state.thread = null;
  if (reason === "project") state.project = null;
  expect(readMobileSidebarUndoContext(target)).toBeNull();
});
