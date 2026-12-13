import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

import { templateProject, withTemporaryDirectory, type XcodeProject } from "./lib/xcodeTestProject";

const require = createRequire(import.meta.url);
const shareExtension = require("./withShareExtensionDisplayName.cjs") as {
  readonly giveShareExtensionOwnFileReferences: (project: XcodeProject) => XcodeProject;
};
const notificationService = require("./withIosNotificationServiceExtension.cjs") as {
  readonly addNotificationServiceTarget: (
    project: XcodeProject,
    options: { readonly bundleIdentifier: string },
  ) => XcodeProject;
};

const SHARE_GROUP = "expo-sharing-extension";

function groups(project: XcodeProject): Array<[string, Record<string, any>]> {
  return Object.entries(project.hash.project.objects.PBXGroup).filter(
    ([key]) => !key.endsWith("_comment"),
  ) as Array<[string, Record<string, any>]>;
}

/** File references that are children of more than one group. */
function sharedReferences(project: XcodeProject): string[] {
  const owners = new Map<string, number>();
  for (const [, group] of groups(project)) {
    for (const child of group.children ?? []) {
      owners.set(child.value, (owners.get(child.value) ?? 0) + 1);
    }
  }
  return [...owners].filter(([, count]) => count > 1).map(([id]) => id);
}

/** expo-sharing's group, built the way its plugin builds it (`addPbxGroup` by path). */
function addExpoSharingGroup(project: XcodeProject): void {
  const { uuid } = project.addPbxGroup(
    ["ShareIntoViewController.swift", `${SHARE_GROUP}.entitlements`, "Info.plist"],
    SHARE_GROUP,
    SHARE_GROUP,
  );
  project.addToPbxGroup(uuid, project.getFirstProject().firstProject.mainGroup);
}

describe("withShareExtensionDisplayName", () => {
  it("gives the share extension an Info.plist reference of its own", () => {
    withTemporaryDirectory((directory) => {
      const project = templateProject(directory);
      notificationService.addNotificationServiceTarget(project, {
        bundleIdentifier: "dev.ryco.app.dev",
      });
      addExpoSharingGroup(project);
      // The `xcode` package reused the notification service's Info.plist reference.
      expect(sharedReferences(project)).toHaveLength(1);

      shareExtension.giveShareExtensionOwnFileReferences(project);

      expect(sharedReferences(project)).toEqual([]);
      const [, shareGroup] = groups(project).find(([, group]) => group.name === SHARE_GROUP)!;
      const plistChild = shareGroup.children.find(
        (child: { comment: string }) => child.comment === "Info.plist",
      );
      const reference = project.hash.project.objects.PBXFileReference[plistChild.value];
      expect(reference.path).toMatch(/^"?Info\.plist"?$/);
      expect(reference.isa).toBe("PBXFileReference");
    });
  });

  it("leaves a project without shared references alone", () => {
    withTemporaryDirectory((directory) => {
      const project = templateProject(directory);
      addExpoSharingGroup(project);
      const before = JSON.stringify(project.hash.project.objects);
      shareExtension.giveShareExtensionOwnFileReferences(project);
      expect(JSON.stringify(project.hash.project.objects)).toBe(before);
    });
  });
});
