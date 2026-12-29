import { isValidElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { splitPullRequestPatch } from "@ryco/mobile-core/features/pullRequests/model/pullRequestDiffModel";

// Keep local state between renders. This suite has no native renderer.
const state = vi.hoisted(() => ({ index: 0, slots: [] as unknown[] }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T,>(initial: T) => {
    const slot = state.index++;
    if (!(slot in state.slots)) state.slots[slot] = initial;
    return [
      state.slots[slot],
      (value: T) => {
        state.slots[slot] = value;
      },
    ];
  },
}));
vi.mock("react-native", () => ({ Pressable: "Pressable", View: "View" }));
vi.mock("../../components/AppSymbol", () => ({ SymbolView: "SymbolView" }));
vi.mock("../../components/AppText", () => ({ AppText: "AppText" }));
vi.mock("../../lib/useThemeColor", () => ({ useThemeColor: () => "#ffffff" }));
vi.mock("./PullRequestPresentation", () => ({ PullRequestDiffStats: "PullRequestDiffStats" }));

import { PullRequestGuide } from "./PullRequestGuide";

type Props = Parameters<typeof PullRequestGuide>[0];

function render(input: Props) {
  state.index = 0;
  const buttons = new Map<string, () => void>();
  function content(node: unknown): string {
    if (Array.isArray(node)) return node.map(content).join("");
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (!isValidElement<{ children?: unknown; disabled?: boolean; onPress?: () => void }>(node))
      return "";
    const label = content(node.props.children);
    if (node.props.onPress && !node.props.disabled) buttons.set(label, node.props.onPress);
    return label;
  }
  const text = content(PullRequestGuide(input));
  return {
    text,
    press: (prefix: string) => {
      const button = [...buttons].find(([label]) => label.startsWith(prefix));
      if (!button) throw new Error(`Missing guide action ${prefix}`);
      button[1]();
    },
  };
}

const files = splitPullRequestPatch(
  [...Array.from({ length: 7 }, (_, i) => `src/file${i}.ts`), "test/a.ts"]
    .map((path) => `diff --git a/${path} b/${path}\n@@ -12,0 +13,1 @@\n+changed`)
    .join("\n"),
);
const revision = { head: "a".repeat(40), base: "b".repeat(40), target: "main", commit: null };

describe("Review guide in the native Files header", () => {
  it("builds on explicit tap, bounds rows, resets section pagination and rechecks every jump", () => {
    state.slots = [];
    const onOpen = vi.fn();
    const patchStillCurrent = vi.fn(() => false);
    const props = { files, revision, expected: 12, patchStillCurrent, onOpen };
    expect(render({ ...props, revision: null }).text).toBe("");
    expect(render(props).text).toBe("Review guide");
    expect(patchStillCurrent).not.toHaveBeenCalled();
    render(props).press("Review guide");
    expect(render(props).text).toBe("Review guide");
    patchStillCurrent.mockReturnValue(true);
    render(props).press("Review guide");
    const page = render(props);
    expect(page.text).toContain("Showing 8 of 12 files.");
    expect(page.text).toContain("src/file0.ts");
    expect(page.text).not.toContain("src/file5.ts");
    page.press("Next");
    const next = render(props);
    expect(next.text).not.toContain("src/file0.ts");
    next.press("src/file5.ts");
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ path: "src/file5.ts", line: 13, side: "right" }),
    );
    patchStillCurrent.mockReturnValue(false);
    next.press("src/file6.ts");
    expect(onOpen).toHaveBeenCalledOnce();
    next.press("Tests");
    expect(render(props).text).toContain("test/a.ts");
    render(props).press("Code and configuration");
    expect(render(props).text).toContain("src/file0.ts");
    render(props).press("Review guide");
    expect(render(props).text).toBe("Review guide");
  });
  it("withdraws jumps while refreshing and requires a rebuild after retarget or patch replacement", () => {
    state.slots = [];
    const props = {
      files,
      revision,
      expected: null,
      patchStillCurrent: () => true,
      onOpen: vi.fn(),
    };
    render(props).press("Review guide");
    const waiting = render({ ...props, revision: null });
    expect(waiting.text).toContain("Waiting for the current patch");
    expect(waiting.text).not.toContain("src/file0.ts");
    const moved = { ...props, revision: { ...revision, target: "stable" } };
    const changed = render(moved);
    expect(changed.text).toContain("Outdated");
    expect(changed.text).not.toContain("src/file0.ts");
    changed.press("Rebuild guide");
    expect(render(moved).text).toContain("src/file0.ts");
    expect(render({ ...moved, files: [...files] }).text).toContain("Rebuild guide");
    expect(props.onOpen).not.toHaveBeenCalled();
  });
});
