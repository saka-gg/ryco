import { describe, expect, it } from "vite-plus/test";

import {
  isProjectGroupArchived,
  isProjectGroupPinned,
  orderByRank,
  pickableProjectGroups,
  projectGroupMembersToUpdate,
  projectGroupRank,
  PROJECT_RANK_ARCHIVED,
  PROJECT_RANK_OPEN,
  PROJECT_RANK_PINNED,
  withoutArchivedProjectGroups,
  type ProjectOrganizationState,
} from "./organization.ts";

const AT = "2026-10-08T10:00:00.000Z";

interface TestProject extends ProjectOrganizationState {
  readonly id: string;
}

const project = (id: string, state: ProjectOrganizationState = {}): TestProject => ({
  id,
  ...state,
});
const self = (item: TestProject) => [item];
const ids = (items: ReadonlyArray<TestProject>) => items.map((item) => item.id);

describe("project group state", () => {
  it("pins a group when any member is pinned", () => {
    expect(isProjectGroupPinned([project("a"), project("b", { pinnedAt: AT })])).toBe(true);
    expect(isProjectGroupPinned([project("a", { pinnedAt: null }), project("b")])).toBe(false);
  });

  it("archives a group only when every member is archived", () => {
    expect(isProjectGroupArchived([project("a", { archivedAt: AT }), project("b")])).toBe(false);
    expect(
      isProjectGroupArchived([project("a", { archivedAt: AT }), project("b", { archivedAt: AT })]),
    ).toBe(true);
    expect(isProjectGroupArchived([])).toBe(false);
  });

  it("ranks archived after open after pinned, archive winning over a pin", () => {
    expect(projectGroupRank([project("a", { pinnedAt: AT })])).toBe(PROJECT_RANK_PINNED);
    expect(projectGroupRank([project("a")])).toBe(PROJECT_RANK_OPEN);
    expect(projectGroupRank([project("a", { pinnedAt: AT, archivedAt: AT })])).toBe(
      PROJECT_RANK_ARCHIVED,
    );
  });
});

describe("orderByRank", () => {
  it("keeps the order within a rank", () => {
    expect(orderByRank(["b1", "a1", "b2", "a2", "c1"], (item) => item.charCodeAt(0))).toEqual([
      "a1",
      "a2",
      "b1",
      "b2",
      "c1",
    ]);
  });

  it("returns the same array when it is already ordered", () => {
    const items = ["a", "a", "b"];
    expect(orderByRank(items, (item) => item.charCodeAt(0))).toBe(items);
  });
});

describe("pickableProjectGroups", () => {
  it("drops archived groups and puts pinned ones first", () => {
    const projects = [
      project("open-1"),
      project("archived", { archivedAt: AT }),
      project("pinned-1", { pinnedAt: AT }),
      project("open-2"),
      project("pinned-2", { pinnedAt: AT }),
      project("pinned-archived", { pinnedAt: AT, archivedAt: AT }),
    ];
    expect(ids(pickableProjectGroups(projects, self))).toEqual([
      "pinned-1",
      "pinned-2",
      "open-1",
      "open-2",
    ]);
  });

  it("keeps a group whose members disagree", () => {
    const groups = [[project("a", { archivedAt: AT }), project("b")]];
    expect(pickableProjectGroups(groups, (group) => group)).toBe(groups);
  });

  it("returns the input when nothing is pinned or archived", () => {
    const projects = [project("a"), project("b")];
    expect(pickableProjectGroups(projects, self)).toBe(projects);
  });
});

describe("withoutArchivedProjectGroups", () => {
  it("keeps archived groups the caller holds on to", () => {
    const projects = [project("a", { archivedAt: AT }), project("b", { archivedAt: AT })];
    expect(ids(withoutArchivedProjectGroups(projects, self, (item) => item.id === "b"))).toEqual([
      "b",
    ]);
  });
});

describe("projectGroupMembersToUpdate", () => {
  it("lists only the members not yet in the requested state", () => {
    const members = [
      project("pinned", { pinnedAt: AT }),
      project("plain"),
      project("archived", { archivedAt: AT }),
    ];
    expect(ids(projectGroupMembersToUpdate(members, { pinned: true }))).toEqual([
      "plain",
      "archived",
    ]);
    expect(ids(projectGroupMembersToUpdate(members, { archived: false }))).toEqual(["archived"]);
    expect(ids(projectGroupMembersToUpdate(members, {}))).toEqual([]);
  });
});
