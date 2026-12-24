import * as fs from "node:fs";
import * as path from "node:path";

import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { generatedDirectory, generateCurrentSwift } from "../scripts/currentContract.ts";
import { generateSwift } from "../scripts/swiftContract.ts";
import {
  command,
  defineFeature,
  Empty,
  list,
  topic,
  type WireSchema,
} from "../src/bridge/define.ts";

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
    expect(swift).toContain("container.encode(title, forKey: .title)");
    expect(swift).toContain("container.encodeIfPresent(count, forKey: .count)");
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
