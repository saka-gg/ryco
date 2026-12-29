import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { TruncatedPath } from "./path-text";

const COMBINED_E = "e\u0301";

afterEach(() => vi.unstubAllGlobals());

function render(leaf: string) {
  return renderToStaticMarkup(<TruncatedPath path={`/project/${leaf}`} monospace />);
}

describe("TruncatedPath", () => {
  it("cuts a long name before its last ten characters", () => {
    expect(render("12345678901234567890")).not.toContain("truncated-path-leaf-end");
    expect(render("123456789012345678901")).toMatch(/leaf-end"[^>]*>2345678901</);
    expect(render(COMBINED_E.repeat(21))).toContain(`>${COMBINED_E.repeat(10)}<`);
  });

  it("renders without Intl.Segmenter, keeping a name it cannot cut safely in one piece", () => {
    const intl = Object.create(Intl) as typeof Intl;
    Object.defineProperty(intl, "Segmenter", { value: undefined });
    vi.stubGlobal("Intl", intl);

    expect(render("123456789012345678901")).toMatch(/leaf-end"[^>]*>2345678901</);
    const accented = COMBINED_E.repeat(21);
    expect(render(accented)).toContain(`>${accented}<`);
    expect(render(accented)).not.toContain("truncated-path-leaf-end");
  });
});
