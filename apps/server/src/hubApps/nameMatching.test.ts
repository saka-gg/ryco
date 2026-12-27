import { describe, expect, it } from "vite-plus/test";

import { matchName, nameWords, type NameCandidate } from "./nameMatching.ts";

const named = (...names: ReadonlyArray<string>): ReadonlyArray<NameCandidate<string>> =>
  names.map((name) => ({ value: name, id: `id:${name}`, names: [name] }));

const models = (
  context: string,
  ...entries: ReadonlyArray<readonly [slug: string, name: string]>
) =>
  entries.map(([slug, name]) => ({
    value: name,
    id: slug,
    names: [slug, name],
    context: [context],
  }));

const claude = models(
  "Claude",
  ["claude-fable-5-2", "Claude Fable 5.2"],
  ["claude-fable-5-1", "Claude Fable 5.1"],
  ["claude-opus-5", "Claude Opus 5"],
  ["claude-opus-5-2", "Claude Opus 5.2"],
);
const codex = models(
  "Codex",
  ["gpt-5.6", "GPT-5.6"],
  ["gpt-5.6-codex", "GPT-5.6 Codex"],
  ["gpt-5.6-codex-mini", "GPT-5.6 Codex Mini"],
);

const valueOf = (query: string, candidates: ReadonlyArray<NameCandidate<string>>) => {
  const match = matchName(query, candidates);
  return match.kind === "match" ? match.value : match.kind;
};

describe("nameWords", () => {
  it("reads a version as one word however it is written", () => {
    for (const name of ["Claude Fable 5.2", "claude-fable-5-2", "CLAUDE_FABLE_5_2"]) {
      expect(nameWords(name)).toEqual(["claude", "fable", "5.2"]);
    }
    expect(nameWords("gpt5.6")).toEqual(["gpt", "5.6"]);
    expect(nameWords("v1.2.3")).toEqual(["1.2.3"]);
    // A date is no part of the version before it.
    expect(nameWords("claude-opus-4-20250514")).toEqual(["claude", "opus", "4", "20250514"]);
    expect(nameWords("gpt-4o mini")).toEqual(["gpt", "4o", "mini"]);
  });

  it("drops accents and punctuation", () => {
    expect(nameWords("  Café: Señor's  App! ")).toEqual(["cafe", "senor", "s", "app"]);
  });
});

describe("matchName", () => {
  it("prefers an exact id, then an exact name", () => {
    const candidates = [
      { value: "by id", id: "ryco", names: ["Something else"] },
      { value: "by name", id: "p2", names: ["ryco"] },
    ];
    expect(matchName("ryco", candidates)).toEqual({ kind: "match", value: "by id", tier: 0 });
    expect(matchName("RYCO!", candidates)).toEqual({ kind: "match", value: "by name", tier: 1 });
  });

  it("finds a project by title or folder whatever its case, spacing and accents", () => {
    const projects = [
      { value: "hub", id: "p1", names: ["Ryco Hub", "ryco-hub"] },
      { value: "site", id: "p2", names: ["Marketing", "acme-website"] },
      { value: "cafe", id: "p3", names: ["Café"] },
    ];
    for (const said of ["ryco hub", "RycoHub", "ryco_hub", "hub"]) {
      expect(valueOf(said, projects)).toBe("hub");
    }
    expect(valueOf("acme website", projects)).toBe("site");
    expect(valueOf("web", projects)).toBe("site");
    expect(valueOf("cafe", projects)).toBe("cafe");
  });

  it("splits a camel case name without losing the whole word", () => {
    expect(valueOf("github", named("My GitHub Page", "Notes"))).toBe("My GitHub Page");
    expect(valueOf("ryco hub", named("RycoHub", "Ryco"))).toBe("RycoHub");
  });

  it("finds a model the way people say it", () => {
    for (const said of [
      "fable 5.2",
      "Fable-5.2",
      "claude fable 5.2",
      "claude-fable-5-2",
      "5.2 fable",
    ]) {
      expect(valueOf(said, claude)).toBe("Claude Fable 5.2");
    }
    expect(valueOf("gpt 5.6", codex)).toBe("GPT-5.6");
    expect(valueOf("gpt-5.6 codex", codex)).toBe("GPT-5.6 Codex");
    expect(valueOf("codex mini", codex)).toBe("GPT-5.6 Codex Mini");
  });

  it("never takes one version for another", () => {
    expect(valueOf("opus 5", claude)).toBe("Claude Opus 5");
    expect(valueOf("opus 5.2", claude)).toBe("Claude Opus 5.2");
    expect(matchName("fable 5", claude)).toMatchObject({ kind: "none" });
    expect(matchName("fable 5.3", claude)).toEqual({
      kind: "none",
      close: ["Claude Fable 5.2", "Claude Fable 5.1"],
    });
  });

  it("asks when several fit", () => {
    expect(matchName("fable", claude)).toEqual({
      kind: "ambiguous",
      choices: ["Claude Fable 5.2", "Claude Fable 5.1"],
      tier: 2,
    });
    expect(matchName("app", named("My App", "App Store Notes"))).toMatchObject({
      kind: "ambiguous",
    });
    expect(matchName("api", named("api", "API"))).toMatchObject({ kind: "ambiguous", tier: 1 });
  });

  it("takes the plain one over its variants", () => {
    expect(valueOf("hub", named("Ryco Hub Mobile", "Ryco Hub"))).toBe("Ryco Hub");
  });

  it("leaves loose matches out when only an exact name will do", () => {
    const levels = [
      { value: "low", id: "low", names: ["Low"] },
      { value: "xhigh", id: "xhigh", names: ["Extra High"] },
    ];
    expect(matchName("high", levels, { exactOnly: true })).toEqual({
      kind: "none",
      close: ["xhigh"],
    });
    expect(matchName("extra high", levels, { exactOnly: true })).toMatchObject({ value: "xhigh" });
    expect(matchName("x-high", levels, { exactOnly: true })).toMatchObject({ kind: "none" });
    expect(matchName("XHIGH", levels, { exactOnly: true })).toMatchObject({ kind: "none" });
  });

  it("matches names in any script and names without words", () => {
    expect(valueOf("プロジェクト", named("プロジェクト", "資料"))).toBe("プロジェクト");
    expect(valueOf("🚀", named("🚀", "🌍"))).toBe("🚀");
    expect(matchName("🎉", named("🚀"))).toEqual({ kind: "none", close: [] });
  });

  it("finds nothing among nothing", () => {
    expect(matchName("ryco", [])).toEqual({ kind: "none", close: [] });
  });
});
