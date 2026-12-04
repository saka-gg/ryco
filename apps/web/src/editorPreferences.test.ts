import { EDITORS } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { isEditorPreferenceEligible } from "./editorPreferences";

describe("isEditorPreferenceEligible", () => {
  it("keeps the terminals workspace-only and every other launcher preference-eligible", () => {
    const terminals = new Set(["terminal", "powershell", "command-prompt"]);
    for (const editor of EDITORS) {
      expect(isEditorPreferenceEligible(editor.id)).toBe(!terminals.has(editor.id));
    }
  });
});
