import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { generatedDirectory, generateCurrentSwift } from "../scripts/currentContract.ts";
import { generateSwift, topLevelTypes } from "../scripts/swiftContract.ts";
import {
  command,
  defineFeature,
  Empty,
  list,
  topic,
  type FeatureContract,
  type WireSchema,
} from "../src/bridge/define.ts";

const packageSources = path.resolve(generatedDirectory, "../..");

const generate = (...contracts: ReadonlyArray<FeatureContract>) =>
  generateSwift({ contracts, services: {}, signals: {} }).files;

/** A feature whose state, result and rows leave their nested types unnamed. */
const unnamed = (feature: string, phase: string) => {
  const Phase = Schema.Struct({ phase: Schema.Literals(["loading", phase]) });
  return defineFeature(feature, {
    topics: {
      list: topic({
        params: Empty,
        state: Phase,
        lists: { rows: list(Schema.Struct({ id: Schema.String, kind: Schema.Literals([phase]) })) },
      }),
      detail: topic({ params: Empty, state: Phase, lists: {} }),
    },
    commands: { save: command({ payload: Phase, result: Phase }) },
  });
};

const swiftOf = (payload: WireSchema) =>
  generateSwift({
    contracts: [
      defineFeature("notes", {
        topics: {},
        commands: { save: command({ payload, result: Empty }) },
      }),
    ],
    services: {},
    signals: {},
  }).files[0]!.content;

describe("the generated Swift", () => {
  it("is up to date (bun run --cwd packages/mobile-core generate:swift)", () => {
    const { files } = generateCurrentSwift();
    expect(fs.readdirSync(generatedDirectory).toSorted()).toEqual(
      files.map((file) => file.name).toSorted(),
    );
    for (const file of files) {
      expect(fs.readFileSync(path.join(generatedDirectory, file.name), "utf8"), file.name).toBe(
        file.content,
      );
    }
  });

  it("writes null where the core expects it and leaves an absent key out", () => {
    const swift = swiftOf(
      Schema.Struct({
        title: Schema.NullOr(Schema.String),
        count: Schema.optionalKey(Schema.Int),
        "wire-name": Schema.Number,
      }),
    );
    expect(swift).toContain("public var title: String?");
    expect(swift).toContain("public var count: Int?");
    expect(swift).toContain('case wireName = "wire-name"');
    expect(swift).toContain("container.encode(self.title, forKey: .title)");
    expect(swift).toContain("container.encodeIfPresent(self.count, forKey: .count)");
  });

  it("compares text exactly, and leaves a struct without any to Swift", () => {
    const swift = swiftOf(Schema.Struct({ count: Schema.Int, tags: Schema.Array(Schema.String) }));
    expect(swift).toContain("guard left.count == right.count else");
    expect(swift).toContain("guard ExactText.equal(left.tags, right.tags) else");
    expect(swiftOf(Schema.Struct({ count: Schema.Int }))).not.toContain("static func ==");
  });

  it("turns structs with a shared literal into an enum", () => {
    const swift = swiftOf(
      Schema.Struct({
        part: Schema.Union([
          Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
          Schema.Struct({ type: Schema.Literal("image"), url: Schema.String }),
        ]).annotate({ identifier: "Part" }),
      }),
    );
    expect(swift).toContain("public enum NotesPart: Codable, Hashable, Sendable {");
    expect(swift).toContain("case image(NotesPartImage)");
  });

  it("refuses what Swift could not read", () => {
    expect(() => swiftOf(Schema.Struct({ at: Schema.DateTimeUtcFromString }))).toThrow(
      "must be plain JSON",
    );
    expect(() =>
      swiftOf(Schema.Struct({ mixed: Schema.Union([Schema.String, Schema.Int]) })),
    ).toThrow("without a shared literal field");
  });

  it("names a nested type after its feature, topic and place", () => {
    const [tasks, notes] = generate(unnamed("tasks", "ready"), unnamed("notes", "failed"));
    expect(topLevelTypes(tasks!.content)).toEqual([
      "TasksListTopic",
      "TasksDetailTopic",
      "TasksSaveCommand",
      "TasksListTopicRowsRowKind",
      "TasksListTopicRowsRow",
      "TasksListTopicStatePhase",
      "TasksDetailTopicStatePhase",
      "TasksSaveCommandResultPhase",
      "TasksSaveCommandPhase",
      "TasksContract",
    ]);
    expect(topLevelTypes(notes!.content)).toContain("NotesListTopicStatePhase");
  });

  it("refuses two features that come to the same name", () => {
    const named = (feature: string, identifier: string) =>
      defineFeature(feature, {
        topics: {},
        commands: {
          [feature]: command({
            payload: Schema.Struct({
              row: Schema.Struct({ id: Schema.String }).annotate({ identifier }),
            }),
            result: Empty,
          }),
        },
      });
    expect(() => generate(named("thread", "ListRow"), named("thread-list", "Row"))).toThrow(
      "Two Swift types would be called ThreadListRow, from thread and thread-list.",
    );
  });

  it("refuses a feature Swift cannot name types after", () => {
    expect(() => generate(unnamed("3d", "ready"))).toThrow("must start with a letter");
  });

  it("does not take the name of a type written by hand", () => {
    const byHand = fs
      .readdirSync(packageSources, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".swift") && !file.includes("Generated"))
      .flatMap((file) => topLevelTypes(fs.readFileSync(path.join(packageSources, file), "utf8")));
    expect(byHand).toContain("TopicStore");
    const generated = generateCurrentSwift().files.flatMap((file) => topLevelTypes(file.content));
    expect(generated.filter((name) => byHand.includes(name))).toEqual([]);
  });

  it("refuses names and values Swift cannot tell apart", () => {
    const refused = (schema: WireSchema) => () => swiftOf(Schema.Struct({ value: schema }));
    expect(refused(Schema.Literals(["+", "-"]))).toThrow(
      'NotesSaveCommandValue: "+" has no letter or digit',
    );
    expect(refused(Schema.Literals(["a-b", "aB"]))).toThrow('"a-b" and "aB" would both be called');
    expect(refused(Schema.Literals(["none", "none-value"]))).toThrow("would both be called");
    expect(refused(Schema.Struct({ "a-b": Schema.String, aB: Schema.String }))).toThrow(
      '"a-b" and "aB" would both be called',
    );
    expect(() =>
      swiftOf(Schema.Struct({ value: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
    ).toThrow("NotesSaveCommand.value may be missing and may be null");
  });

  it("refuses a list whose rows are not structs with a plain id", () => {
    const rows = (item: Parameters<typeof list>[0], appendable: ReadonlyArray<string> = []) =>
      generate(
        defineFeature("notes", {
          topics: {
            all: topic({
              params: Empty,
              state: Empty,
              lists: { rows: { item, appendable } },
            }),
          },
          commands: {},
        }),
      );
    const Part = (type: string) => Schema.Struct({ type: Schema.Literal(type), id: Schema.String });
    expect(() => rows(Schema.Union([Part("a"), Part("b")]))).toThrow("must be a struct");
    const Row = Schema.Struct({ id: Schema.String, text: Schema.NullOr(Schema.String) });
    expect(() => rows(Row, ["text"])).toThrow(".text must be a plain string");
  });

  // Seconds, and only on a Mac: what the assertions above cannot show.
  it.skipIf(process.platform !== "darwin")(
    "compiles, whatever the contract calls things",
    { timeout: 120_000 },
    () => {
      const Awkward = Schema.Literals([
        "none",
        "some",
        "all-cases",
        "self",
        "init",
        "default",
        "2x",
        'a"b\\(c)\n',
      ]);
      const Part = (type: string) =>
        Schema.Struct({ type: Schema.Literal(type), value: Schema.String });
      const awkward = defineFeature("awkward", {
        topics: {
          all: topic({
            params: Schema.Struct({ name: Schema.String }),
            state: Schema.Struct({
              kind: Schema.NullOr(Awkward),
              self: Schema.NullOr(Schema.String).annotate({ description: "One.\rTwo.\r\nThree." }),
              hashValue: Schema.Int,
              // What the generated code calls its own things, and keywords.
              ...Object.fromEntries(
                (
                  "precedencegroup await async any some each copy consume then yield macro discard " +
                  "container encoder decoder value change tag name state lists try case"
                )
                  .split(" ")
                  .map((name) => [name, Schema.Int]),
              ),
              init: Schema.optionalKey(Schema.Number),
              "2x": Schema.Array(Schema.Array(Schema.NullOr(Schema.Int))),
            }),
            lists: {
              delta: list(Schema.Struct({ id: Schema.String })),
              snapshot: list(Schema.Struct({ id: Schema.String })),
              change: list(Schema.Struct({ id: Schema.String })),
              default: list(Schema.Struct({ id: Schema.String, in: Schema.String }), {
                appendable: ["in"],
              }),
            },
          }),
        },
        commands: {
          save: command({
            payload: Schema.Struct({
              part: Schema.Union([Part("none"), Part("self"), Part("init"), Part("a-b")]),
            }),
            result: Empty,
            errors: ["none", "default", "all-cases"],
          }),
        },
      });
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-swift-"));
      try {
        const files = generate(awkward, unnamed("tasks", "ready"), unnamed("notes", "failed")).map(
          ({ name, content }) => {
            const file = path.join(directory, name);
            fs.writeFileSync(file, content);
            return file;
          },
        );
        const support = ["BridgeTypes.swift", "ExactText.swift", "KeyedList.swift"].map((file) =>
          path.join(packageSources, "Contract", file),
        );
        const compile = () =>
          execFileSync(
            "xcrun",
            ["swiftc", "-typecheck", "-swift-version", "6", "-warnings-as-errors"].concat(
              ["-module-cache-path", path.join(directory, "modules")],
              ["-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos15`],
              support,
              files,
            ),
            { encoding: "utf8", stdio: "pipe" },
          );
        expect(compile).not.toThrow();
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  it("changes a feature's fingerprint with its contract only", () => {
    const fingerprint = (item: "a" | "b") =>
      generateSwift({
        contracts: ["notes", "tags"].map((name) =>
          defineFeature(name, {
            topics: {
              all: topic({
                params: Empty,
                state: Empty,
                lists: {
                  rows: list(
                    Schema.Struct({
                      id: Schema.String,
                      ...(name === "notes" ? { [item]: Schema.String } : {}),
                    }),
                  ),
                },
              }),
            },
            commands: {},
          }),
        ),
        services: {},
        signals: {},
      }).fingerprints;
    expect(fingerprint("a").notes).not.toBe(fingerprint("b").notes);
    expect(fingerprint("a").tags).toBe(fingerprint("b").tags);
  });
});
