import { EnvironmentId, ThreadId, type ThreadLineage, type ThreadWorkGroup } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { planWorkGroups, type WorkGroupItem, type WorkGroupPlan } from "./workGroups.ts";

const A = EnvironmentId.make("node-a");
const B = EnvironmentId.make("node-b");

let clock = 0;
function item(
  id: string,
  input: {
    env?: EnvironmentId;
    parent?: string;
    root?: string;
    relationship?: string;
    workGroup?: ThreadWorkGroup;
    pinned?: boolean;
  } = {},
): WorkGroupItem {
  const environmentId = input.env ?? A;
  clock += 1;
  return {
    key: `${environmentId}:${id}`,
    environmentId,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, clock)).toISOString(),
    pinned: input.pinned ?? false,
    lineage: input.parent
      ? ({
          parentThreadId: ThreadId.make(input.parent),
          rootThreadId: ThreadId.make(input.root ?? input.parent),
          relationship: input.relationship ?? "delegated",
        } as ThreadLineage)
      : null,
    workGroup: input.workGroup,
  };
}

const startedBy = (id: string, environmentId = A): ThreadWorkGroup => ({
  startedBy: { environmentId, threadId: ThreadId.make(id), nodeLabel: "Studio" },
});
const peers = (...ids: Array<string | [EnvironmentId, string]>): ThreadWorkGroup => ({
  peers: ids.map((id) =>
    typeof id === "string"
      ? { threadId: ThreadId.make(id) }
      : { environmentId: id[0], threadId: ThreadId.make(id[1]) },
  ),
});
const shape = (plan: WorkGroupPlan) =>
  plan.groups.map((group) => group.members.map((member) => `${member.depth} ${member.key}`));

describe("planWorkGroups", () => {
  it("puts a thread started on another node under the thread that started it", () => {
    const plan = planWorkGroups([
      item("root"),
      item("local", { parent: "root" }),
      item("remote", { env: B, workGroup: startedBy("root") }),
      item("remote-child", { env: B, parent: "remote" }),
      item("other"),
    ]);
    expect(shape(plan)).toEqual([
      ["0 node-a:root", "1 node-a:local", "1 node-b:remote", "2 node-b:remote-child"],
    ]);
    expect(plan.startedByKey.get("node-b:remote")).toBe("node-a:root");
  });

  it("finds threads of a node this client lists under another id than the link names", () => {
    const ownId = EnvironmentId.make("own-id-of-a");
    const child = item("child", { env: B, workGroup: startedBy("root", ownId) });
    const plan = planWorkGroups([item("root"), child]);
    expect(shape(plan)).toEqual([["0 node-a:root", "1 node-b:child"]]);
    expect(plan.startedByKey.get("node-b:child")).toBe("node-a:root");
    expect(
      shape(planWorkGroups([item("x"), item("y", { env: B, workGroup: peers([ownId, "x"]) })])),
    ).toEqual([["0 node-a:x", "0 node-b:y"]]);
  });

  it("does not guess between two threads with the recorded id, nor takes its own node's", () => {
    const ownId = EnvironmentId.make("own-id-of-a");
    const child = item("child", { env: B, workGroup: startedBy("root", ownId) });
    const elsewhere = item("root", { env: EnvironmentId.make("node-c") });
    expect(planWorkGroups([item("root"), elsewhere, child]).groups).toEqual([]);
    expect(planWorkGroups([item("root", { env: B }), child]).groups).toEqual([]);
  });

  it("leaves a thread on its own when its parent is not listed, and walks past one in between", () => {
    const middle = item("middle", { parent: "root" });
    const child = item("child", { env: B, workGroup: startedBy("middle") });
    const root = item("root");
    expect(planWorkGroups([root, child]).groups).toEqual([]);
    expect(
      shape(planWorkGroups([root, child], { recordsByKey: new Map([[middle.key, middle]]) })),
    ).toEqual([["0 node-a:root", "1 node-b:child"]]);
  });

  it("uses the chain's root when a thread in between was deleted, but never a fork's source", () => {
    expect(shape(planWorkGroups([item("r"), item("c", { parent: "gone", root: "r" })]))).toEqual([
      ["0 node-a:r", "1 node-a:c"],
    ]);
    const fork = item("fork", { parent: "r", relationship: "forked" });
    expect(
      planWorkGroups([item("r"), item("c", { parent: "fork", root: "r" })], {
        recordsByKey: new Map([[fork.key, fork]]),
      }).groups,
    ).toEqual([]);
  });

  it("groups threads that message each other, whichever side recorded it", () => {
    const plan = planWorkGroups([
      item("one"),
      item("two", { env: B, workGroup: peers([A, "one"]) }),
      item("three", { workGroup: peers([B, "two"]) }),
      item("alone"),
    ]);
    expect(shape(plan)).toEqual([["0 node-a:one", "0 node-b:two", "0 node-a:three"]]);
    expect([...plan.messagesByKey.get("node-b:two")!]).toEqual(["node-a:one", "node-a:three"]);
  });

  it("keeps two groups apart that message each other, and adds a lone thread to the oldest", () => {
    const plan = planWorkGroups([
      item("first"),
      item("first-child", { parent: "first" }),
      item("second"),
      item("second-child", { parent: "second", workGroup: peers("first-child") }),
      item("lone", { workGroup: peers("second-child", "first") }),
    ]);
    expect(shape(plan)).toEqual([
      ["0 node-a:first", "1 node-a:first-child", "0 node-a:lone"],
      ["0 node-a:second", "1 node-a:second-child"],
    ]);
  });

  it("takes a pinned thread out of its parent's group, with the threads it started", () => {
    const plan = planWorkGroups([
      item("root"),
      item("a", { parent: "root" }),
      item("pinned", { parent: "root", pinned: true, workGroup: peers("root") }),
      item("below", { parent: "pinned", root: "root" }),
      item("pinned-single", { pinned: true, workGroup: peers("root") }),
    ]);
    expect(shape(plan)).toEqual([
      ["0 node-a:root", "1 node-a:a"],
      ["0 node-a:pinned", "1 node-a:below"],
    ]);
  });

  it("survives threads that name each other as parent", () => {
    const plan = planWorkGroups([
      item("x", { env: B, workGroup: startedBy("y") }),
      item("y", { workGroup: startedBy("x", B) }),
      item("z", { parent: "y" }),
    ]);
    expect(shape(plan)).toEqual([["0 node-a:y", "1 node-a:z"]]);
  });

  it("prefers the user's title, then the generated one, of the group's top threads", () => {
    const titled = (root: ThreadWorkGroup, joinedWith: ThreadWorkGroup) =>
      planWorkGroups([
        item("t1", { workGroup: root }),
        item("t2", { workGroup: { ...peers("t1"), ...joinedWith } }),
      ]).groups[0]?.title;
    expect(titled({ title: "Generated" }, {})).toBe("Generated");
    expect(titled({ title: "Generated" }, { customTitle: "Mine" })).toBe("Mine");
    expect(titled({}, {})).toBeNull();
  });

  it("names the threads that keep the user's title, also once an older thread joined", () => {
    const older = item("older");
    const renamed = item("renamed", { workGroup: { ...peers("older"), customTitle: "Mine" } });
    const other = item("other", { workGroup: { ...peers("renamed"), customTitle: "Other" } });
    expect(planWorkGroups([older, renamed]).groups[0]).toMatchObject({
      title: "Mine",
      customTitleKeys: ["node-a:renamed"],
    });
    expect(planWorkGroups([older, renamed, other]).groups[0]).toMatchObject({
      title: "Mine",
      customTitleKeys: ["node-a:renamed", "node-a:other"],
    });
  });
});
