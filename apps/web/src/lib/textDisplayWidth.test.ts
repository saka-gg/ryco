import { describe, expect, it } from "vite-plus/test";

import { textDisplayWidth } from "./textDisplayWidth";

describe("textDisplayWidth", () => {
  it("counts ASCII one column per character", () => {
    expect(textDisplayWidth("")).toBe(0);
    expect(textDisplayWidth("abc 123")).toBe(7);
  });

  it("counts East Asian wide and fullwidth characters two columns", () => {
    expect(textDisplayWidth("日本語")).toBe(6);
    expect(textDisplayWidth("한국어")).toBe(6);
    expect(textDisplayWidth("ｶﾀｶﾅ")).toBe(4); // halfwidth katakana stays narrow
    expect(textDisplayWidth("ＡＢ")).toBe(4);
    expect(textDisplayWidth("a中b")).toBe(4);
  });

  it("counts combining marks and zero-width characters no columns", () => {
    expect(textDisplayWidth("é")).toBe(1);
    expect(textDisplayWidth("Zürich")).toBe(6);
    expect(textDisplayWidth("a​b")).toBe(2);
    expect(textDisplayWidth("́")).toBe(0);
  });

  it("counts emoji two columns, sequences included", () => {
    expect(textDisplayWidth("✅")).toBe(2);
    expect(textDisplayWidth("👍🏽")).toBe(2);
    expect(textDisplayWidth("👨‍👩‍👧")).toBe(2);
    expect(textDisplayWidth("🇩🇪")).toBe(2);
    expect(textDisplayWidth("❤️")).toBe(2);
    expect(textDisplayWidth("ok ✅")).toBe(5);
  });

  it("keeps text-style symbols one column", () => {
    expect(textDisplayWidth("©")).toBe(1);
    expect(textDisplayWidth("→")).toBe(1);
    expect(textDisplayWidth("Grüße")).toBe(5);
  });
});
