import { EnvironmentId, ProjectId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import type {
  SidebarProjectGroupMember,
  SidebarProjectSnapshot,
} from "../../../sidebarProjectGrouping";
import { resolveAutomationsProject } from "./automationsProject.logic";

const LOCAL = EnvironmentId.make("env-local");
const STUDIO = EnvironmentId.make("env-studio");

function member(environmentId: EnvironmentId, id: string): SidebarProjectGroupMember {
  return {
    id: ProjectId.make(id),
    environmentId,
    name: id,
    cwd: `/${id}`,
    defaultModelSelection: null,
    scripts: [],
    physicalProjectKey: `${environmentId}:/${id}`,
    environmentLabel: null,
  };
}

function project(key: string, members: readonly SidebarProjectGroupMember[]) {
  return {
    ...members[0]!,
    projectKey: key,
    displayName: key,
    groupedProjectCount: members.length,
    environmentPresence: "mixed",
    memberProjects: members,
    memberProjectRefs: members.map((entry) => ({
      environmentId: entry.environmentId,
      projectId: entry.id,
    })),
    remoteEnvironmentLabels: [],
  } as SidebarProjectSnapshot;
}

const ryco = project("ryco", [member(LOCAL, "ryco-local"), member(STUDIO, "ryco-studio")]);
const hub = project("hub", [member(LOCAL, "hub-local")]);
const snapshots = [ryco, hub];

describe("resolveAutomationsProject", () => {
  const last = { projectKey: "hub", environmentId: hub.environmentId, projectId: hub.id };

  it("finds a logical project by any of its checkouts", () => {
    expect(
      resolveAutomationsProject(snapshots, { env: STUDIO, project: "ryco-studio" }, last),
    ).toBe(ryco);
  });

  it("never redirects a missing target to a different project", () => {
    expect(
      resolveAutomationsProject(
        snapshots,
        { env: STUDIO, project: "ryco-local", mode: "new" },
        last,
      ),
    ).toBeNull();
  });

  it("restores the last project even after regrouping, then falls back to the first", () => {
    expect(resolveAutomationsProject(snapshots, {}, last)).toBe(hub);
    expect(resolveAutomationsProject(snapshots, {}, { ...last, projectKey: "regrouped" })).toBe(
      hub,
    );
    expect(resolveAutomationsProject([ryco], {}, last)).toBe(ryco);
    expect(resolveAutomationsProject(snapshots, {}, null)).toBe(ryco);
    expect(resolveAutomationsProject([], {}, last)).toBeNull();
  });
});
