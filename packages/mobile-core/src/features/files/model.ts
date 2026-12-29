import {
  workspaceFileBasename,
  workspaceFileParentPath,
  workspacePathMatchRanges,
} from "@ryco/client-runtime/state/files";
import type { ProjectReadFileResult } from "@ryco/contracts";

/** How many lines one part of a file has. */
export const PAGE_LINES = 500;

export interface FilePage {
  readonly id: string;
  readonly firstLine: number;
  readonly text: string;
}

/** The text in parts of whole lines. A file's last line break is no line of its own. */
export function filePages(contents: string): {
  readonly pages: ReadonlyArray<FilePage>;
  readonly lineCount: number;
} {
  const lines = contents.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  const pages: FilePage[] = [];
  for (let start = 0; start < lines.length; start += PAGE_LINES) {
    pages.push({
      id: `page-${start / PAGE_LINES}`,
      firstLine: start + 1,
      text: lines.slice(start, start + PAGE_LINES).join("\n"),
    });
  }
  return { pages, lineCount: lines.length };
}

const LANGUAGE_BY_NAME: Readonly<Record<string, string>> = {
  dockerfile: "docker",
  makefile: "makefile",
  gemfile: "ruby",
  rakefile: "ruby",
  podfile: "ruby",
  "cmakelists.txt": "cmake",
  ".gitignore": "ini",
  ".editorconfig": "ini",
  ".npmrc": "ini",
  ".zshrc": "bash",
  ".bashrc": "bash",
};

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  h: "c",
  hpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  m: "objective-c",
  mm: "objective-cpp",
  htm: "html",
  conf: "ini",
  cfg: "ini",
  properties: "ini",
  xcconfig: "ini",
  plist: "xml",
  entitlements: "xml",
  storyboard: "xml",
  patch: "diff",
  markdown: "markdown",
  bash: "bash",
};

/** The highlighter's name for a file's language; one it does not know stays plain. */
export function fileLanguage(path: string): string | null {
  const name = workspaceFileBasename(path).toLowerCase();
  const byName = LANGUAGE_BY_NAME[name];
  if (byName !== undefined) return byName;
  if (name.startsWith(".env")) return "bash";
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return null;
  const extension = name.slice(dot + 1);
  return LANGUAGE_BY_EXTENSION[extension] ?? extension;
}

/** Where the search matched in the name; a match in the folders before it is not marked. */
export function nameMatches(path: string, query: string) {
  const nameStart = path.length - workspaceFileBasename(path).length;
  return workspacePathMatchRanges(path, query).flatMap(({ start, end }) => {
    const from = Math.max(start, nameStart);
    return end > from ? [{ start: from - nameStart, length: end - from }] : [];
  });
}

/**
 * What went wrong with a file beyond what the shared classification knows, from the words of the
 * machine. They name whole paths and are English, so no screen shows them.
 */
export function otherFileFailure(
  message: string,
): "loop" | "outside" | "denied" | "binary" | "other" {
  if (/ELOOP|symbolic links/iu.test(message)) return "loop";
  if (/must (?:be relative to|stay within) the project root/iu.test(message)) return "outside";
  if (/EACCES|EPERM|permission denied/iu.test(message)) return "denied";
  // An image or a PDF by name only.
  if (/not a supported preview/iu.test(message)) return "binary";
  return "other";
}

/** A text as it is on the machine, which sends it without its mark and with plain line breaks. */
export function textBytes(
  file: Pick<ProjectReadFileResult, "contents" | "encoding" | "lineEnding">,
): Uint8Array {
  const text = file.lineEnding === "crlf" ? file.contents.replaceAll("\n", "\r\n") : file.contents;
  return new TextEncoder().encode(file.encoding === "utf8-bom" ? `\uFEFF${text}` : text);
}

export const folderOf = (path: string): string => workspaceFileParentPath(path) ?? "";

export function isDocumentPath(path: string): boolean {
  return path.toLowerCase().endsWith(".pdf");
}
