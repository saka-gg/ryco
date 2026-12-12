import { EnvironmentId, ProjectId, ThreadId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";
import { scopedThreadKey } from "../../scoped.ts";
import { SHARING_PRIVACY_OFF } from "../threads/sharingPrivacy.ts";
import type { Project, SidebarThreadSummary } from "../threads/types.ts";
import { collectGroupChats, groupChatOptions, groupMembers } from "./threadGroups.ts";

const laptop = EnvironmentId.make("laptop");
const studio = EnvironmentId.make("studio");
const projectId = ProjectId.make("project");
const threadId = ThreadId.make("chat");
const machines = [
  { environmentId: laptop, label: "Laptop" },
  { environmentId: studio, label: "Workstation" },
];
const project = (environmentId: EnvironmentId, name: string): Project => ({
  id: projectId,
  environmentId,
  name,
  cwd: "/repo",
  scripts: [],
  defaultModelSelection: null,
});
const summary = (
  environmentId: EnvironmentId,
  patch: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary => ({
  id: threadId,
  environmentId,
  projectId,
  title: "Design review",
  interactionMode: "default",
  session: null,
  archivedAt: null,
  latestTurn: null,
  createdAt: "2026-10-10T00:00:00Z",
  latestUserMessageAt: null,
  worktreePath: null,
  branch: null,
  hasActionableProposedPlan: false,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  ...patch,
});

describe("thread group picker", () => {
  it("uses scoped keys, owner-local delegations, and machine-specific project labels", () => {
    const chats = collectGroupChats(
      machines,
      [{ [threadId]: summary(laptop) }, { [threadId]: summary(studio) }],
      [{ [projectId]: project(laptop, "Alpha") }, { [projectId]: project(studio, "Beta") }],
      SHARING_PRIVACY_OFF,
    );
    expect(chats.size).toBe(2);
    const members = groupMembers(
      laptop,
      {
        taskId: "task",
        title: "Test",
        links: [],
        delegations: [{ threadId }],
        threadGroup: "listed",
        state: "todo",
        revision: 1,
      },
      chats,
    );
    expect(members[0]?.chat?.project).toBe("Alpha");
    for (const query of ["", "design", " bETa ", "WorkStation"]) {
      expect(groupChatOptions(chats, members, query).map((chat) => chat.ref)).toEqual([
        { environmentId: studio, threadId },
      ]);
    }
    expect(groupChatOptions(chats, members, "alpha")).toEqual([]);
  });
  it("withholds hidden, private, archived, mixed-scope and absent summaries", () => {
    for (const entry of [
      summary(laptop, { tags: ["Private"] }),
      summary(laptop, { hiddenAt: "2026-12-10" }),
      summary(laptop, { archivedAt: "2026-12-10" }),
      summary(laptop, { id: ThreadId.make("other") }),
      summary(studio),
    ]) {
      const chats = collectGroupChats(machines, [{ [threadId]: entry }, null], [], {
        active: true,
        privateTagKeys: new Set(["private"]),
      });
      expect(chats.size).toBe(0);
    }
    const mismatch = collectGroupChats(
      machines,
      [{ [threadId]: summary(laptop) }, null],
      [{ [projectId]: project(studio, "Secret") }],
      SHARING_PRIVACY_OFF,
    );
    expect(mismatch.get(scopedThreadKey({ environmentId: laptop, threadId }))?.project).toBe("");
  });
  it("limits the most recent suggestions after search and membership filtering", () => {
    const rows = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => {
        const id = ThreadId.make(String(i));
        return [
          id,
          summary(laptop, {
            id,
            title: i % 2 === 0 ? "Release" : "Other",
            latestUserMessageAt: new Date(i * 1000).toISOString(),
          }),
        ];
      }),
    );
    const chats = collectGroupChats(machines, [rows, null], [], SHARING_PRIVACY_OFF);
    const key = scopedThreadKey({ environmentId: laptop, threadId: ThreadId.make("58") });
    expect(
      groupChatOptions(chats, [{ key }], "RELEASE").map((chat) => Number(chat.ref.threadId)),
    ).toEqual([56, 54, 52, 50, 48, 46, 44, 42, 40, 38, 36, 34]);
  });
});
