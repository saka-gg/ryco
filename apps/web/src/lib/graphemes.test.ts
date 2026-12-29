import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { splitGraphemes } from "./graphemes";
import { textDisplayWidth } from "./textDisplayWidth";

const FAMILY = "👨‍👩‍👧";
const COMBINED_E = "e\u0301";

afterEach(() => vi.unstubAllGlobals());

function withoutSegmenter() {
  const intl = Object.create(Intl) as typeof Intl;
  Object.defineProperty(intl, "Segmenter", { value: undefined });
  vi.stubGlobal("Intl", intl);
}

describe("splitGraphemes", () => {
  it("keeps combining marks and emoji sequences whole", () => {
    expect(splitGraphemes(`a${COMBINED_E}${FAMILY}`)).toEqual(["a", COMBINED_E, FAMILY]);
    expect(splitGraphemes("")).toEqual([]);
  });

  it("splits ASCII without Intl.Segmenter and declines anything it could cut wrongly", () => {
    withoutSegmenter();
    expect(splitGraphemes("ab-1")).toEqual(["a", "b", "-", "1"]);
    expect(splitGraphemes(`a${COMBINED_E}`)).toBeNull();
    expect(splitGraphemes(FAMILY)).toBeNull();
  });

  it("leaves text width measurable without Intl.Segmenter", () => {
    withoutSegmenter();
    expect(textDisplayWidth("a中b")).toBe(4);
    expect(textDisplayWidth(COMBINED_E)).toBe(1);
  });
});
