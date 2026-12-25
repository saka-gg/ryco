import { describe, expect, it } from "vite-plus/test";

import { fileLanguage, filePages, nameMatches, PAGE_LINES } from "./model.ts";

describe("filePages", () => {
  it("cuts a file into parts of whole lines that join to the same text", () => {
    const text = Array.from({ length: PAGE_LINES + 2 }, (_, index) => `line ${index}`).join("\n");
    const { pages, lineCount } = filePages(text);
    expect(lineCount).toBe(PAGE_LINES + 2);
    expect(pages.map((page) => page.firstLine)).toEqual([1, PAGE_LINES + 1]);
    expect(pages.map((page) => page.text).join("\n")).toBe(text);
  });

  it("does not count the last line break as a line, and reads every kind of break", () => {
    expect(filePages("one\r\ntwo\rthree\n")).toEqual({
      pages: [{ id: "page-0", firstLine: 1, text: "one\ntwo\nthree" }],
      lineCount: 3,
    });
    expect(filePages("").lineCount).toBe(1);
  });
});

describe("fileLanguage", () => {
  it("goes by name, then by ending", () => {
    expect(fileLanguage("deploy/Dockerfile")).toBe("docker");
    expect(fileLanguage(".env.local")).toBe("bash");
    expect(fileLanguage("src/main.swift")).toBe("swift");
    expect(fileLanguage("LICENSE")).toBeNull();
  });
});

describe("nameMatches", () => {
  it("marks matches in the name only", () => {
    expect(nameMatches("router/Router.swift", "rout")).toEqual([{ start: 0, length: 4 }]);
  });
});
