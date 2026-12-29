import type { SidebarThreadSummary } from "@ryco/client-runtime/state/threads";
import { EnvironmentId, ProjectId, ThreadId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { flattenInboxSections, type InboxGroupChoice } from "./inboxListModel.ts";
import {
  buildInboxSections,
  createInboxSectionStabilizer,
  type InboxEnvironment,
  type InboxSection,
} from "./inboxModel.ts";
import { buildGroupedChatsSections, inboxSectionThreads } from "./inboxWorkGroupModel.ts";

const MAC = EnvironmentId.make("mac");
const STUDIO = EnvironmentId.make("studio");
const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const connected = {
  connectionState: "connected",
  threadSettlementSupported: true,
  threadSnoozeSupported: true,
  mutationReady: true,
  shellCurrent: true,
} as const;
const environments: ReadonlyArray<InboxEnvironment> = [
  { environmentId: MAC, label: "MacBook", ...connected },
  { environmentId: STUDIO, label: "Studio", ...connected },
];

/** Threads start a minute apart, in the order a test lists them. */
let minute = 0;
function thread(
  environmentId: EnvironmentId,
  id: string,
  overrides: Partial<SidebarThreadSummary> = {},
): SidebarThreadSummary {
  minute += 1;
  const at = new Date(Date.parse("2026-12-25T09:00:00.000Z") + minute * 60_000).toISOString();
  return {
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    title: id,
    interactionMode: "default",
    session: null,
    createdAt: at,
    archivedAt: null,
    updatedAt: at,
    latestTurn: null,
    branch: null,
    worktreePath: null,
    worktreeId: null,
    latestUserMessageAt: at,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...overrides,
  };
}

const startedBy = (id: string, environmentId = MAC, nodeLabel = "MacBook") => ({
  workGroup: { startedBy: { environmentId, threadId: ThreadId.make(id), nodeLabel } },
});
const settled = {
  settledOverride: "settled" as const,
  settledAt: "2026-12-25T11:00:00.000Z",
};
const approval = { hasPendingApprovals: true };

function list(
  threads: ReadonlyArray<SidebarThreadSummary>,
  pinned: ReadonlyArray<string> = [],
): ReadonlyArray<InboxSection> {
  const sections = buildInboxSections({
    projects: [],
    worktrees: [],
    threads,
    environments,
    nowMs: NOW,
    pinnedThreadKeys: pinned,
  });
  return buildGroupedChatsSections(sections, { threads, environments });
}

/** Per section: a thread's id, or a group's as "first+others". */
const shape = (sections: ReadonlyArray<InboxSection>) =>
  Object.fromEntries(
    sections.map((section) => [
      section.key,
      section.rows.map((row) =>
        row.workGroup
          ? row.workGroup.rows.map((member) => member.threadId).join("+")
          : row.threadId,
      ),
    ]),
  );

function items(
  sections: ReadonlyArray<InboxSection>,
  options: {
    groupChoices?: ReadonlyMap<string, InboxGroupChoice>;
    uncappedGroupKeys?: ReadonlySet<string>;
  } = {},
) {
  return flattenInboxSections({ sections, settledOpen: true, settledVisibleCount: 20, ...options });
}

describe("work groups in Chats", () => {
  it("groups a thread with the one that started it on another machine", () => {
    const sections = list([
      thread(MAC, "plan"),
      thread(STUDIO, "build", startedBy("plan")),
      thread(MAC, "alone"),
    ]);
    expect(shape(sections)).toEqual({ groups: ["plan+build"], recent: ["alone"] });
    expect(sections[0]!.rows[0]!.workGroup).toMatchObject({
      total: 2,
      machines: [{ label: "MacBook" }, { label: "Studio" }],
    });
  });

  it.each(["thread", "environment", "stale"] as const)(
    "keeps a group open and unfinished while %s delivery is uncertain",
    (scope) => {
      const threads = [thread(MAC, "plan"), thread(STUDIO, "build", startedBy("plan"))];
      const build = (uncertain: boolean) => {
        const machines = environments.map((environment) =>
          environment.environmentId === STUDIO
            ? {
                ...environment,
                stale: scope === "stale",
                deliveryUnknown: uncertain && scope === "environment",
              }
            : environment,
        );
        const sections = buildInboxSections({
          projects: [],
          worktrees: [],
          threads,
          environments: machines,
          nowMs: NOW,
          deliveryUnknownThreadIds: new Set(
            uncertain && scope !== "environment" ? ["studio:build"] : [],
          ),
        });
        return buildGroupedChatsSections(sections, { threads, environments: machines });
      };
      const uncertain = build(true);
      const group = uncertain.find((section) => section.key === "groups")?.rows[0]?.workGroup;
      expect(group).toMatchObject({
        state: scope === "stale" ? "offline" : "delivery-unknown",
        finished: 1,
        total: 2,
        unfinishedKeys: ["studio:build"],
      });
      expect(items(uncertain).find((item) => item.kind === "work-group")).toMatchObject({
        expanded: true,
      });

      const reconciled = build(false);
      expect(
        reconciled.find((section) => section.key === "groups")?.rows[0]?.workGroup,
      ).toMatchObject({ state: "idle", finished: 2, total: 2 });
      expect(items(reconciled).find((item) => item.kind === "work-group")).toMatchObject({
        expanded: false,
      });
    },
  );

  it("lists a waiting thread in Needs you and in its group, under different keys", () => {
    const sections = list([
      thread(MAC, "plan"),
      thread(STUDIO, "build", { ...startedBy("plan"), ...approval }),
    ]);
    expect(shape(sections)).toEqual({ "needs-you": ["build"], groups: ["plan+build"] });
    const listed = items(sections);
    expect(listed.map((item) => item.key)).toEqual([
      "section:needs-you",
      "studio:build",
      "section:groups",
      "group:mac:plan",
      "member:mac:plan",
      "member:studio:build",
    ]);
    // Both rows retain the waiting status and open the same thread for review.
    expect(
      listed
        .filter((item) => item.kind === "thread" && item.row.state === "needs-input")
        .map((item) => item.key),
    ).toEqual(["studio:build", "member:studio:build"]);
    expect(inboxSectionThreads(sections).map((row) => row.threadId)).toEqual(["build", "plan"]);
  });

  it("keeps a group whose first thread is pinned in Pinned, and a settled one in Done", () => {
    const sections = list(
      [
        thread(MAC, "pinned"),
        thread(MAC, "child", { ...startedBy("pinned"), ...approval }),
        thread(MAC, "old", settled),
        thread(STUDIO, "old-child", { ...startedBy("old"), ...settled }),
      ],
      ["mac:pinned"],
    );
    expect(shape(sections)).toEqual({
      pinned: ["pinned+child"],
      "needs-you": ["child"],
      settled: ["old+old-child"],
    });
  });

  it("does not list a waiting pinned thread twice when it stands on its own", () => {
    const sections = list(
      [thread(MAC, "pinned", approval), thread(MAC, "a"), thread(STUDIO, "b", startedBy("a"))],
      ["mac:pinned"],
    );
    expect(shape(sections)).toEqual({ pinned: ["pinned"], groups: ["a+b"] });
  });

  it("leaves snoozed threads out of the group", () => {
    const sections = list([
      thread(MAC, "plan"),
      thread(STUDIO, "build", startedBy("plan")),
      thread(STUDIO, "later", {
        ...startedBy("plan"),
        snoozedAt: "2026-12-25T11:30:00.000Z",
        snoozedUntil: "2026-12-26T09:00:00.000Z",
      }),
    ]);
    expect(shape(sections)).toEqual({ groups: ["plan+build"], snoozed: ["later"] });
  });

  it("opens a group with work left, closes a finished one, and lets a choice lapse", () => {
    const done = list([thread(MAC, "plan"), thread(STUDIO, "build", startedBy("plan"))]);
    const open = list([
      thread(MAC, "plan"),
      thread(STUDIO, "build", { ...startedBy("plan"), ...approval }),
    ]);
    const expanded = (
      sections: ReadonlyArray<InboxSection>,
      groupChoices?: ReadonlyMap<string, InboxGroupChoice>,
    ) =>
      items(sections, groupChoices ? { groupChoices } : {}).find(
        (item) => item.kind === "work-group",
      );
    expect(expanded(done)).toMatchObject({ expanded: false });
    expect(expanded(open)).toMatchObject({ expanded: true });
    const closed = new Map([["mac:plan", { open: false, done: false }]]);
    expect(expanded(open, closed)).toMatchObject({ expanded: false });
    const reopened = new Map([["mac:plan", { open: true, done: true }]]);
    expect(expanded(done, reopened)).toMatchObject({ expanded: true });
    // Closed while it worked: once finished, the choice no longer counts either way.
    expect(expanded(done, new Map([["mac:plan", { open: true, done: false }]]))).toMatchObject({
      expanded: false,
    });
  });

  it("folds finished threads past the limit, never one with work left", () => {
    const sections = list([
      thread(MAC, "plan"),
      ...Array.from({ length: 13 }, (_, index) =>
        thread(STUDIO, `t${index}`, {
          ...startedBy("plan"),
          ...(index === 12 ? approval : {}),
        }),
      ),
    ]).filter((section) => section.key === "groups");
    const capped = items(sections);
    expect(capped.filter((item) => item.kind === "thread")).toHaveLength(10);
    expect(capped.map((item) => item.key)).toContain("member:studio:t12");
    expect(capped.at(-1)).toMatchObject({ kind: "work-group-more", remaining: 4 });
    const all = items(sections, { uncappedGroupKeys: new Set(["mac:plan"]) });
    expect(all.filter((item) => item.kind === "thread")).toHaveLength(14);
    expect(all.at(-1)).toMatchObject({ kind: "work-group-more", remaining: 0 });
  });

  it("keeps the identity of the threads that did not change", () => {
    const plan = thread(MAC, "plan");
    const build = thread(STUDIO, "build", startedBy("plan"));
    const stabilize = createInboxSectionStabilizer();
    const first = stabilize(list([plan, build]));
    expect(stabilize(list([plan, build]))).toBe(first);
    const next = stabilize(list([plan, { ...build, title: "build it" }]));
    const before = first[0]!.rows[0]!.workGroup!.rows;
    const after = next[0]!.rows[0]!.workGroup!.rows;
    expect(after[0]).toBe(before[0]);
    expect(after[1]!.title).toBe("build it");
  });

  it("names the machine a thread came from while the thread itself is not listed", () => {
    const threads = [thread(STUDIO, "build", startedBy("gone", EnvironmentId.make("den"), "Den"))];
    const [section] = list(threads);
    expect(section!.key).toBe("recent");
    expect(section!.rows[0]!.parentTitle).toBe("Den");
  });
});
