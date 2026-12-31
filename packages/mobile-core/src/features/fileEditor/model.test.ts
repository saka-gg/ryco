import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import { mobileFileEditorMessages } from "@ryco/client-runtime/i18n/messages/mobileFileEditor";
import { WORKSPACE_FILE_PREVIEW_MAX_BYTES } from "@ryco/client-runtime/state/files";
import type { ProjectReadFileResult } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  draftProblem,
  editorFailure,
  editorProblem,
  FILE_EDIT_MAX_CHARACTERS,
  fileChangedSinceOpened,
  fileEditBase,
  fileEditState,
  fileWriteInput,
} from "./model.ts";

const read: ProjectReadFileResult = {
  relativePath: "src/login.ts",
  contents: "first\nsecond\n",
  version: "v1",
  encoding: "utf8",
  lineEnding: "lf",
};
const base = fileEditBase(read);

describe("editing a workspace file", () => {
  it("counts pasted CR, LF and CRLF breaks once and ignores the trailing break", () => {
    for (const ending of ["\n", "\r", "\r\n"]) {
      const text = ["one", "", "three", ""].join(ending);
      expect(fileEditState("", text)).toEqual({ dirty: true, lineCount: 3 });
    }
  });

  it("uses the original version, encoding and line endings even after a newer read", () => {
    const opened = fileEditBase({ ...read, encoding: "utf8-bom", lineEnding: "crlf" });
    expect(fileChangedSinceOpened(opened, { version: "v2" })).toBe(true);
    const contents = "new\n";
    const next = { cwd: "/repo", relativePath: read.relativePath, contents };
    expect(fileWriteInput({ ...next, base: opened })).toEqual({
      ...next,
      expectedVersion: "v1",
      encoding: "utf8-bom",
      lineEnding: "crlf",
    });
    expect(fileEditState(opened.contents, contents)).toEqual({ dirty: true, lineCount: 1 });
    expect(fileEditState(opened.contents, read.contents)).toEqual({ dirty: false, lineCount: 2 });
  });

  it("requires a complete read with a usable write guard, including for empty files", () => {
    expect(editorProblem(null)).toBeTruthy();
    expect(editorProblem({ ...read, contents: "", unchanged: true })).toBeTruthy();
    expect(editorProblem({ ...read, contents: "" })).toBeNull();
    expect(draftProblem("", base)).toBeNull();
    for (const version of ["", " ", "v1 ", "x".repeat(129)]) {
      expect(editorProblem({ ...read, version })).toContain("version");
      expect(draftProblem("edit", { ...base, version })).toContain("version");
    }
    expect(editorProblem({ ...read, lineEnding: "mixed" })).toContain("mixed");
    expect(draftProblem("edit", { ...base, lineEnding: "mixed" })).toContain("mixed");
  });

  it("rejects NUL and isolated surrogate halves without rejecting valid pairs", () => {
    for (const contents of ["a\0b", "\uD83D", "a\uDC00", "\uDC00\uD83D"]) {
      expect(editorProblem({ ...read, contents })).toBeTruthy();
      expect(draftProblem(contents, base)).toBeTruthy();
    }
    const contents = "🌲".repeat(FILE_EDIT_MAX_CHARACTERS / 2);
    expect(editorProblem({ ...read, contents })).toBeNull();
    expect(draftProblem(contents, base)).toBeNull();
    expect(editorProblem({ ...read, contents: contents + "!" })).toContain("too large");
    expect(draftProblem(contents + "!", base)).toContain("too large");
  });

  it("includes the BOM and every restored line break in the server byte cap", () => {
    // Each CJK character is three bytes. Leave three bytes for the BOM and two for CRLF.
    const body = "木".repeat((WORKSPACE_FILE_PREVIEW_MAX_BYTES - 5) / 3);
    const bom = { ...read, encoding: "utf8-bom", lineEnding: "crlf" } as const;
    expect(editorProblem({ ...bom, contents: body + "\n" })).toBeNull();
    expect(editorProblem({ ...bom, contents: body + "\n!" })).toContain("too large");
    for (const ending of ["\n", "\r", "\r\n"]) {
      expect(draftProblem(body + ending, bom)).toBeNull();
      expect(draftProblem(body + ending + "!", bom)).toContain("too large");
      expect(draftProblem(body + ending + "!", { ...bom, encoding: "utf8" })).toBeNull();
    }
    // Pasted CRLF is stored as one byte when the original file used LF or CR.
    for (const lineEnding of ["lf", "cr"] as const) {
      expect(draftProblem(body + "\r\n!", { ...bom, lineEnding })).toBeNull();
      expect(draftProblem(body + "\r\n!!", { ...bom, lineEnding })).toContain("too large");
    }
  });

  it("reports only known reasons and translates them without forwarding diagnostics", async () => {
    const previous = i18n.getSnapshot().selection;
    try {
      await i18n.select(resolveLocaleSelection("de", []));
      const t = i18n.translator(i18n.getSnapshot(), mobileFileEditorMessages);
      for (const kind of ["conflict", "deleted", "unsupported", "failed"] as const) {
        const error = { reason: kind, message: "private diagnostic" };
        expect(editorFailure(error, t)).toEqual({ kind, message: t(kind) });
      }
      expect(editorFailure(new Error("private diagnostic"), t)).toEqual({
        kind: "failed",
        message: "Die Datei konnte nicht gespeichert werden.",
      });
      expect(editorFailure({ reason: "denied" }, t).kind).toBe("failed");
      expect(editorProblem({ ...read, lineEnding: "mixed" }, t)).toContain("Zeilenenden");
      expect(draftProblem("bad\0text", base, t)).toContain("Zeichen");
    } finally {
      await i18n.select(previous);
    }
  });
});
