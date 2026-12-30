import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { mobileProjectCloneMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectClone";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { ProjectImportId } from "@ryco/contracts/project-copy";
import { describe, expect, it } from "vite-plus/test";

import {
  addProjectActionLabel,
  cloneButton,
  cloneDraft,
  cloneInput,
  cloneStartPath,
} from "./model.ts";

const studio = EnvironmentId.make("studio");
const laptop = EnvironmentId.make("laptop");
const url = "https://example.org/team/notes.git";
const ids = {
  projectId: ProjectId.make("notes"),
  importId: ProjectImportId.make("c9843b46-dd3b-4ffe-9f91-f1f39eeddb31"),
};

describe("the clone destination", () => {
  it("prefers the selected machine's suggested folder and infers home only there", () => {
    const projects = [
      { environmentId: laptop, cwd: "/Users/alex/dev/repo" },
      { environmentId: studio, cwd: "/opt/app" },
      { environmentId: studio, cwd: "/home/sam/dev/app" },
    ];
    expect(
      cloneStartPath(
        { homeDirectory: "/home/user", defaultProjectDirectory: "/srv/code" },
        projects,
        studio,
      ),
    ).toEqual({ knownHome: "/home/user", startPath: "/srv/code" });
    expect(cloneStartPath(null, projects, studio)).toEqual({
      knownHome: "/home/sam",
      startPath: "/home/sam",
    });
    expect(cloneStartPath(null, projects, null)).toEqual({ knownHome: null, startPath: "/" });
  });

  it("previews exactly the leaf sent to the machine across platform paths", () => {
    for (const [parent, expected] of [
      ["/", "/notes"],
      ["/srv/code/", "/srv/code/notes"],
      ["C:\\Code", "C:\\Code\\notes"],
      ["\\\\desk\\share", "\\\\desk\\share\\notes"],
    ] as const) {
      const remoteUrl = "  git@example.org:team/notes.git  ";
      expect(cloneDraft(remoteUrl, parent)).toEqual({
        folderName: "notes",
        destinationPath: expected,
      });
      expect(cloneInput({ ...ids, parent, remoteUrl })).toMatchObject({
        ...ids,
        destinationPath: expected,
        title: "notes",
        source: { kind: "clone", remoteName: "origin", remoteUrl: remoteUrl.trim() },
        settings: null,
        setup: null,
        followUpThread: null,
      });
    }
  });

  it("never treats a missing or relative parent as a root or a repository name as navigation", () => {
    for (const parent of ["", "   ", "relative", "/srv/code/../other"]) {
      expect(cloneDraft(url, parent).destinationPath).toBeNull();
      expect(cloneInput({ ...ids, remoteUrl: url, parent })).toBeNull();
    }
    for (const remoteUrl of [
      "  ",
      "https://example.org/team/.",
      "https://example.org/team/..",
      "https://example.org/team/.git",
      "git@example.org:team/.. .git",
    ]) {
      expect(cloneDraft(remoteUrl, "/code")).toEqual({ folderName: null, destinationPath: null });
      expect(cloneInput({ ...ids, remoteUrl, parent: "/code" })).toBeNull();
    }
  });

  it("uses the shared import validation for rejected URLs", () => {
    expect(
      cloneInput({
        ...ids,
        remoteUrl: "https://user:password@example.org/team/notes.git",
        parent: "/code",
      }),
    ).toBeNull();
  });

  it("keeps the Expo source English while native changes language", async () => {
    expect(cloneButton(false, null, "Studio")).toEqual({
      disabled: true,
      label: "Clone to Studio",
    });
    expect(cloneButton(true, "notes", "Studio")).toEqual({ disabled: true, label: "Starting…" });
    const previous = i18n.getSnapshot().selection;
    try {
      await i18n.select(resolveLocaleSelection("de", []));
      const t = i18n.translator(i18n.getSnapshot(), mobileProjectCloneMessages);
      expect(cloneButton(false, "notes", "Studio", t)).toEqual({
        disabled: false,
        label: "Auf Studio klonen",
      });
      expect(addProjectActionLabel("folder", "Studio", t)).toBe("Diesen Ordner hinzufügen");
      expect(addProjectActionLabel("clone", "Studio")).toBe("Clone to Studio");
    } finally {
      await i18n.select(previous);
    }
  });
});
