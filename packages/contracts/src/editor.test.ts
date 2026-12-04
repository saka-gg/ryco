import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { AvailableEditors } from "./editor.ts";

describe("AvailableEditors", () => {
  it("keeps the editors this build knows and leaves out ones a newer node added", () => {
    expect(
      Schema.decodeUnknownSync(AvailableEditors)([
        "vscode",
        "an-editor-from-the-future",
        "powershell",
      ]),
    ).toEqual(["vscode", "powershell"]);
  });

  it("encodes the ids unchanged", () => {
    expect(Schema.encodeSync(AvailableEditors)(["terminal", "command-prompt"])).toEqual([
      "terminal",
      "command-prompt",
    ]);
  });
});
