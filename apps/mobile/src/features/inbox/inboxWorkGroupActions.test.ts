import type { SidebarUndoContext } from "@ryco/client-runtime/state/threads";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@ryco/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type {
  InboxThreadRow,
  InboxWorkGroup,
} from "@ryco/mobile-core/features/chats/model/inboxModel";

const io = vi.hoisted(() => ({
  alert: vi.fn(),
  dispatch: vi.fn(async (_command: { type: string; threadId: string }) => ({ sequence: 1 })),
  supported: true,
  offline: new Set<string>(),
  notices: [] as ReadonlyArray<{
    count?: number | undefined;
    copy?: { title: string } | undefined;
  }>,
}));
vi.mock("react-native", () => ({ Alert: { alert: io.alert } }));
vi.mock("../../lib/ids", () => ({ newCommandId: () => `command-${Math.random()}` }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "uuid" }));
vi.mock("../../connection/environmentApi", () => ({
  ensureEnvironmentApi: () => ({ orchestration: { dispatchCommand: io.dispatch } }),
}));
vi.mock("../../state/environmentServerConfigs", () => ({
  readEnvironmentServerConfig: () => ({
    environment: { capabilities: { threadWorkGroups: io.supported } },
  }),
}));
vi.mock("../../state/sidebarUndo", async () => {
  const { createSidebarUndoHistory } = await import("@ryco/client-runtime/state/threads");
  const generation = {};
  const readMobileSidebarUndoContext = (target: ScopedThreadRef) =>
    io.offline.has(target.environmentId)
      ? null
      : ({
          generation,
          api: { orchestration: { dispatchCommand: io.dispatch } },
          supported: true,
        } as object as SidebarUndoContext);
  return {
    readMobileSidebarUndoContext,
    sidebarUndo: createSidebarUndoHistory({
      readContext: readMobileSidebarUndoContext,
      newCommandId: () =>
        "undo" as ReturnType<Parameters<typeof createSidebarUndoHistory>[0]["newCommandId"]>,
      changed: (next) => {
        io.notices = next;
      },
      failed: vi.fn(),
    }),
  };
});

import {
  buildWorkGroupMenuActions,
  restoreGeneratedGroupTitle,
  saveWorkGroupTitle,
  settleFinishedGroupThreads,
} from "./inboxWorkGroupActions";

function row(id: string, overrides: Partial<InboxThreadRow> = {}): InboxThreadRow {
  return {
    key: `mac:${id}`,
    environmentId: EnvironmentId.make("mac"),
    threadId: ThreadId.make(id),
    attentionState: "active",
    finished: true,
    mutationEnabled: true,
    canSettle: true,
    ...overrides,
  } as InboxThreadRow;
}

function group(
  rows: ReadonlyArray<InboxThreadRow>,
  customTitleKeys: ReadonlyArray<string> = [],
): InboxWorkGroup {
  return { rows, customTitleKeys } as InboxWorkGroup;
}

const sent = () => io.dispatch.mock.calls.map(([command]) => command);
const disabled = (target: InboxWorkGroup) =>
  Object.fromEntries(
    buildWorkGroupMenuActions(target).map((action) => [
      action.id,
      action.attributes?.disabled === true,
    ]),
  );

beforeEach(() => {
  vi.clearAllMocks();
  io.supported = true;
  io.offline.clear();
});

describe("a work group's menu", () => {
  it("renames the first thread's title, or the one that shows", async () => {
    await saveWorkGroupTitle(group([row("first"), row("second")]), "Release");
    await saveWorkGroupTitle(group([row("first"), row("second")], ["mac:second"]), "Release 2");
    expect(sent()).toMatchObject([
      { type: "thread.work-group.rename", threadId: "first", title: "Release" },
      { type: "thread.work-group.rename", threadId: "second", title: "Release 2" },
    ]);
  });

  it("clears every title of the user's to bring the generated one back", async () => {
    restoreGeneratedGroupTitle(group([row("a"), row("b")], ["mac:a", "mac:b"]));
    await vi.waitFor(() =>
      expect(sent()).toMatchObject([
        { threadId: "a", title: null },
        { threadId: "b", title: null },
      ]),
    );
  });

  it("offers the generated title only on a renamed group, and no renaming on an older node", () => {
    expect(disabled(group([row("a")]))).toEqual({ rename: false, "settle-finished": false });
    io.supported = false;
    expect(disabled(group([row("a", { finished: false })], ["mac:a"]))).toEqual({
      rename: true,
      "generated-title": true,
      "settle-finished": true,
    });
  });

  it("settles only the finished threads, with one Undo for all of them", async () => {
    await settleFinishedGroupThreads(
      group([
        row("a"),
        row("b"),
        row("working", { finished: false }),
        row("done", { attentionState: "settled" }),
      ]),
    );
    expect(sent()).toMatchObject([
      { type: "thread.settle", threadId: "a" },
      { type: "thread.settle", threadId: "b" },
    ]);
    expect(io.notices).toMatchObject([{ count: 2, copy: { title: "2 threads settled" } }]);
    expect(io.alert).not.toHaveBeenCalled();
  });

  it("says when a machine could not be reached", async () => {
    io.offline.add("studio");
    await settleFinishedGroupThreads(
      group([row("a"), row("b", { environmentId: EnvironmentId.make("studio") })]),
    );
    expect(sent()).toHaveLength(1);
    expect(io.alert).toHaveBeenCalledExactlyOnceWith(
      "Could not settle 1 thread",
      "The machine is not ready. Try again when it reconnects.",
    );
  });
});
