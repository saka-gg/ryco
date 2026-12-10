import { describe, expect, it } from "vite-plus/test";

import { containsRtlText, dominantTextDirection, proseDirection } from "./textDirection.ts";

describe("dominantTextDirection", () => {
  it("keeps a Persian sentence RTL when it opens with a Latin name", () => {
    expect(
      dominantTextDirection(
        "netkeep وقتی یک rule را ارزیابی می‌کند، یک رشته را با نام آن جریان مقایسه می‌کند.",
      ),
    ).toBe("rtl");
  });

  it("keeps a Persian sentence RTL when it opens with a bold English label", () => {
    expect(dominantTextDirection("Stripe، Linear، GitHub: حالت خالی معمولاً یک جمله است.")).toBe(
      "rtl",
    );
  });

  it("gives each Latin identifier one vote, however many letters it has", () => {
    expect(
      dominantTextDirection(
        "رفتم سراغ src/app/layout.tsx و دیدم که provider مربوط به theme داخل RootLayout گذاشته شده و مشکل از useEffect بود.",
      ),
    ).toBe("rtl");
  });

  it("reads Hebrew as RTL, including a sentence that opens with Latin", () => {
    expect(dominantTextDirection("שלום עולם, זהו טקסט בעברית.")).toBe("rtl");
    expect(dominantTextDirection("netkeep בודק את החיבור ומשווה את השם מול הכלל.")).toBe("rtl");
  });

  it("keeps English prose with a short RTL quote LTR", () => {
    expect(
      dominantTextDirection("The error says «خطا رخ داد» and the branch is protected, so stop."),
    ).toBe("ltr");
    expect(dominantTextDirection("Run the tests before you push.")).toBe("ltr");
  });

  it("breaks a word tie on letters", () => {
    expect(dominantTextDirection("سلام hi")).toBe("rtl");
    expect(dominantTextDirection("س hello")).toBe("ltr");
  });

  it("counts non-ASCII Latin and other scripts as LTR, and ignores digits and marks", () => {
    expect(dominantTextDirection("Größe Ångström ١٢٣ ٤٥٦")).toBe("ltr");
    expect(dominantTextDirection("漢字 中文 ✓ שלום")).toBe("ltr");
    expect(dominantTextDirection("𝐀𝐁 שלום עולם")).toBe("rtl");
  });

  it("returns null when there are no letters", () => {
    expect(dominantTextDirection("")).toBeNull();
    expect(dominantTextDirection("123 — !!! ٤٥")).toBeNull();
  });
});

describe("proseDirection", () => {
  it("leaves text without RTL characters to inheritance", () => {
    expect(containsRtlText("Plain English, café and 漢字.")).toBe(false);
    expect(proseDirection("Plain English, café and 漢字.")).toBeUndefined();
  });

  it("returns the dominant direction of text with RTL characters", () => {
    expect(containsRtlText("hello سلام")).toBe(true);
    expect(proseDirection("سلام دنیا، hello")).toBe("rtl");
    expect(proseDirection("Hello world, this is mostly English سلام")).toBe("ltr");
    expect(proseDirection("٤٥ ؟")).toBeUndefined();
  });
});
