import { EnvironmentId, ProjectId, ThreadId, type ThreadWorkGroup } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { SidebarThreadSummary } from "./types.ts";
import {
  compareWorkGroupSummaries,
  groupWorkRows,
  isWorkGroupDone,
  workGroupCounts,
  workGroupPlacesLabel,
  workGroupStatusLabel,
  type WorkGroupRow,
} from "./workGroupRows.ts";

const A = EnvironmentId.make("node-a");
const B = EnvironmentId.make("node-b");

interface Input {
  readonly env?: EnvironmentId;
  readonly state?: string;
  readonly project?: string;
  readonly workGroup?: ThreadWorkGroup;
  readonly runningSince?: string;
}

function plan(inputs: Readonly<Record<string, Input>>) {
  const at = (index: number) => new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
  const entries = Object.entries(inputs);
  const rows = entries.map(([id, input], index): WorkGroupRow => ({
    key: `${input.env ?? A}:${id}`,
    environmentId: input.env ?? A,
    title: id,
    state: input.state ?? "idle",
    pinned: false,
    projectLabel: input.project ?? "Ryco",
    runningSince: input.runningSince ?? null,
    updatedAt: at(index),
  }));
  const threads = entries.map(([id, input], index): SidebarThreadSummary => ({
    environmentId: input.env ?? A,
    id: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    title: id,
    interactionMode: "default",
    session: null,
    createdAt: at(index),
    archivedAt: null,
    updatedAt: at(index),
    latestTurn: null,
    branch: null,
    worktreePath: null,
    worktreeId: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...(input.workGroup ? { workGroup: input.workGroup } : {}),
  }));
  return groupWorkRows({
    rows,
    threads,
    environments: [
      { environmentId: A, label: "MacBook" },
      { environmentId: B, label: "Studio" },
    ],
    isEligible: () => true,
    isFinished: (row) => row.state === "idle",
  });
}

const startedBy = (id: string): ThreadWorkGroup => ({
  startedBy: { environmentId: A, threadId: ThreadId.make(id), nodeLabel: "MacBook" },
});

describe("groupWorkRows", () => {
  it("sums up a group across machines and projects by its most pressing thread", () => {
    const { groups, originByKey } = plan({
      root: {},
      build: {
        env: B,
        state: "working",
        project: "Hub",
        workGroup: startedBy("root"),
        runningSince: "2026-01-01T00:05:00.000Z",
      },
      review: { env: B, state: "needs-input", workGroup: startedBy("root") },
    });
    const { rows, summary } = groups[0]!;
    expect(summary).toMatchObject({
      title: "root",
      state: "needs-input",
      finished: 1,
      total: 3,
      runningSince: "2026-01-01T00:05:00.000Z",
      projects: ["Ryco", "Hub"],
      machines: [
        { label: "MacBook", count: 1 },
        { label: "Studio", count: 2 },
      ],
    });
    expect(workGroupPlacesLabel(summary, { nameMachine: true })).toBe("2 projects · 2 machines");
    expect(workGroupCounts(rows, summary, (row) => row.state)).toEqual([
      "1 working",
      "1 needs-input",
      "1 finished",
    ]);
    expect(originByKey.get("node-b:build")?.startedBy).toEqual({
      title: "root",
      machineLabel: "MacBook",
      otherMachine: true,
      outsideGroup: false,
    });
  });

  it("puts groups with work left first and names a single place", () => {
    const { groups } = plan({
      busy: {},
      worker: { state: "working", workGroup: startedBy("busy") },
      done: {},
      helper: { workGroup: startedBy("done") },
    });
    const sorted = groups.map((group) => group.summary).toSorted(compareWorkGroupSummaries);
    expect(sorted.map((summary) => [summary.title, isWorkGroupDone(summary)])).toEqual([
      ["busy", false],
      ["done", true],
    ]);
    expect(sorted.map(workGroupStatusLabel)).toEqual(["Working", "Finished"]);
    expect(workGroupPlacesLabel(sorted[0]!, { nameMachine: true })).toBe("Ryco · MacBook");
    expect(workGroupPlacesLabel(sorted[0]!, { nameMachine: false })).toBe("Ryco");
  });
});
