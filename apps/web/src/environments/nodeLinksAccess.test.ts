import { SAVED_ENVIRONMENT_CONFIG_SNAPSHOT_WAIT_MS } from "@ryco/client-runtime/connection";
import { EnvironmentId } from "@ryco/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { subscribeNodeIdentities } from "./nodeIdentity";
import { holdNodeForLinks, readNodeOwnFacts } from "./nodeLinksAccess";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  acquire: vi.fn(),
  registry: new Set<() => void>(),
}));

vi.mock("./nodeCatalog", () => ({ subscribeNodeCatalog: () => () => undefined }));
vi.mock("./runtime", () => ({
  readEnvironmentConnection: mocks.read,
  listEnvironmentConnections: () => [mocks.read()].filter(Boolean),
  subscribeEnvironmentConnections: (listener: () => void) => {
    mocks.registry.add(listener);
    return () => mocks.registry.delete(listener);
  },
}));
vi.mock("./acquireNode", () => ({ acquireNode: mocks.acquire }));
vi.mock("../platform/desktopWorkspace", () => ({}));

const route = EnvironmentId.make("hub-mini");
const own = EnvironmentId.make("own-mini");
const descriptor = { environmentId: own, capabilities: { nodeLinks: true } };

function machine() {
  const shell = vi.fn().mockReturnValue({});
  const readNodeDescriptor = vi.fn().mockReturnValue(null);
  const changes = () => {
    const listeners = new Set<() => void>();
    return {
      listeners,
      emit: () => Array.from(listeners).forEach((listener) => listener()),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  };
  const config = changes();
  const session = changes();
  const release = vi.fn();
  const list = vi.fn();
  const getConfig = vi.fn().mockResolvedValue({ environment: descriptor });
  const connection = {
    knownEnvironment: { source: "hub-hosted" },
    config: { readNodeDescriptor, subscribe: config.subscribe },
    sessionReadiness: { read: () => !!shell(), subscribe: session.subscribe },
    shellSnapshotReadiness: { read: shell },
    client: { server: { getConfig }, nodeLinks: { list } },
  };
  mocks.read.mockReturnValue(connection);
  mocks.acquire.mockResolvedValue({
    environmentId: route,
    isCurrent: () => mocks.read() === connection,
    withLease: (run: () => void) => run(),
    release,
  });
  return { shell, readNodeDescriptor, config, session, getConfig, release, list };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  mocks.read.mockReturnValue(null);
});

it("follows the current session on a route, without retaining connections", () => {
  const changed = vi.fn();
  const first = machine();
  const stop = subscribeNodeIdentities(changed);
  expect(readNodeOwnFacts(route)).toBeNull();
  first.readNodeDescriptor.mockReturnValue(descriptor);
  first.session.emit();
  expect(changed).toHaveBeenCalledOnce();
  expect(readNodeOwnFacts(route)).toEqual({ environmentId: own, nodeLinks: true });
  const next = machine();
  for (const listener of mocks.registry) listener();
  expect(readNodeOwnFacts(route)).toBeNull();
  expect(first.session.listeners.size).toBe(0);
  expect(next.session.listeners.size).toBe(1);
  stop();
  expect(mocks.registry.size + next.session.listeners.size).toBe(0);
  expect(mocks.acquire).not.toHaveBeenCalled();
});

it("uses the acquired peer's id when the shell arrives first and rejects a replaced attempt", async () => {
  const node = machine();
  const acquiring = holdNodeForLinks(route);
  await vi.waitFor(() => expect(node.config.listeners.size).toBe(1));
  node.readNodeDescriptor.mockReturnValue(descriptor);
  node.config.emit();
  const held = await acquiring;
  expect(held.environmentId).toBe(own);
  expect(node.config.listeners.size + node.session.listeners.size).toBe(0);
  expect(node.getConfig).not.toHaveBeenCalled();
  node.readNodeDescriptor.mockReturnValue({ ...descriptor, environmentId: "replacement" });
  await expect(held.api.list()).rejects.toThrow("changed its identity");
  node.shell.mockReturnValue({});
  await expect(held.api.list()).rejects.toThrow("not connected");
  expect(node.list).not.toHaveBeenCalled();
  held.release();
  expect(node.release).toHaveBeenCalledOnce();
});

it("cleans up a pending hold when the socket closes before the descriptor arrives", async () => {
  const node = machine();
  const result = expect(holdNodeForLinks(route)).rejects.toThrow("Stopped waiting");
  await vi.waitFor(() => expect(node.config.listeners.size).toBe(1));
  node.shell.mockReturnValue(null);
  node.session.emit();
  await result;
  expect(node.config.listeners.size + node.session.listeners.size).toBe(0);
  expect(node.getConfig).not.toHaveBeenCalled();
  expect(node.release).toHaveBeenCalledOnce();
});

it("bounds the fallback if the stream does not answer and refuses an unsupported peer", async () => {
  vi.useFakeTimers();
  const node = machine();
  node.getConfig.mockResolvedValue({ environment: { ...descriptor, capabilities: {} } });
  const result = expect(holdNodeForLinks(route)).rejects.toThrow("Update Ryco");
  await vi.advanceTimersByTimeAsync(SAVED_ENVIRONMENT_CONFIG_SNAPSHOT_WAIT_MS);
  await result;
  expect(node.getConfig).toHaveBeenCalledOnce();
  expect(node.release).toHaveBeenCalledOnce();
  expect(node.config.listeners.size + node.session.listeners.size).toBe(0);
});
