import type { ProjectFileChangeSubscribe } from "@ryco/client-runtime/rpc/projectFileWatch";
import type { ProjectFileChangeEvent } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { STUDIO, startMachinesHost, thread } from "../../../test/support/chatsHost.ts";
import { filesContract } from "../files/contract.ts";
import { filesFeature } from "../files/feature.ts";
import { createPlaces } from "../files/places.ts";
import { watchEditorFile } from "./watch.ts";

const scope = { environmentId: STUDIO, threadId: "chat", projectId: null };
const cwd = "/work/trees/login";
const path = "src/app.ts";
const current: ProjectFileChangeEvent = { type: "current", version: "v1" };

async function start() {
  const release = vi.fn();
  const subscribeFileChanges = vi.fn<ProjectFileChangeSubscribe>(() => release);
  const readFile = vi.fn(async () => ({
    relativePath: path,
    contents: "first",
    version: "v1",
    encoding: "utf8",
    lineEnding: "lf",
  }));
  const host = await startMachinesHost(filesContract, filesFeature, {
    api: { projects: { subscribeFileChanges, readFile } },
  });
  host.addMachine(STUDIO, "Studio", "owner", (config) => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: { ...config.environment.capabilities, projectFileWatch: true },
    },
  }));
  host.sync([thread("chat", { worktreePath: cwd })]);
  const places = createPlaces(host.core);
  const place = places.live(scope, WS_METHODS.projectsSubscribeFileChanges)!;
  const emit = (event: ProjectFileChangeEvent) => subscribeFileChanges.mock.calls[0]![1](event);
  return { ...host, places, place, release, subscribeFileChanges, emit };
}

let host: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  host = await start();
});
afterEach(() => {
  host.dispose();
  expect(host.logged).toEqual([]);
});

describe("the editor’s live file notices", () => {
  it("shares the viewer’s stream, replays its version and keeps following after the viewer closes", async () => {
    const viewer = host.open("file", { ...scope, path, line: null });
    await host.until(() => expect(viewer.read().state.content.kind).toBe("text"));
    host.emit(current);
    const changed = vi.fn();
    const stop = watchEditorFile(host.place, path, changed);
    await Promise.resolve();
    expect(host.subscribeFileChanges).toHaveBeenCalledTimes(1);
    expect(host.subscribeFileChanges.mock.calls[0]?.[0]).toEqual({ cwd, relativePath: path });
    expect(changed).toHaveBeenCalledExactlyOnceWith(current);
    viewer.close();
    expect(host.release).not.toHaveBeenCalled();
    host.emit({ type: "changed", version: "v2" });
    host.emit({ type: "changed", version: null });
    host.emit({ type: "deleted" });
    expect(changed.mock.calls).toEqual([
      [current],
      [{ type: "changed", version: "v2" }],
      [{ type: "changed", version: null }],
      [{ type: "deleted" }],
    ]);
    stop();
    stop();
    host.emit(current);
    expect(host.release).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(4);
  });

  it("drops replay and in-progress notices after an editor leaves", async () => {
    let stopSecond = () => {};
    const stopFirst = watchEditorFile(host.place, path, () => stopSecond());
    host.emit(current);
    const changed = vi.fn();
    stopSecond = watchEditorFile(host.place, path, changed);
    host.emit({ type: "changed", version: "v2" });
    await Promise.resolve();
    expect(changed).not.toHaveBeenCalled();
    stopFirst();
    expect(host.release).toHaveBeenCalledTimes(1);
  });

  it("skips an offline, unsupported or unauthorized watch and any noncanonical path", () => {
    const changed = vi.fn();
    watchEditorFile({ ...host.place, api: null }, path, changed)();
    watchEditorFile({ ...host.place, watchesFiles: false }, path, changed)();
    for (const other of ["../other", "/outside", "src/../other", "bad\0name", " app.ts", ""]) {
      watchEditorFile(host.place, other, changed)();
    }
    host.setConnected(STUDIO, true, "client");
    expect(host.places.live(scope, WS_METHODS.projectsSubscribeFileChanges)).toBeNull();
    expect(host.subscribeFileChanges).not.toHaveBeenCalled();
  });
});
