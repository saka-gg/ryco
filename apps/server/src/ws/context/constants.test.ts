import * as FastCheck from "fast-check";
import { describe, expect, it } from "vitest";

import { encodedJsonBytes, encodedJsonFits } from "./constants.ts";

describe("encodedJsonFits", () => {
  it("answers exactly as measuring the encoded JSON does", () => {
    FastCheck.assert(
      FastCheck.property(
        FastCheck.jsonValue({ noUnicodeString: false, stringUnit: "binary" }),
        (value) => {
          const bytes = encodedJsonBytes(value);
          expect(encodedJsonFits(value, bytes)).toBe(true);
          expect(encodedJsonFits(value, bytes - 1)).toBe(false);
        },
      ),
    );
  });

  it.each([
    ["control characters", "\u001f".repeat(50)],
    ["lone surrogates", "\ud800".repeat(50)],
    ["the longest number", Array.from({ length: 50 }, () => -0.0000012345678901234567)],
    ["omitted and null-encoded undefined", { a: undefined, b: [undefined, null] }],
    ["values with their own encoding", [new Date(0), { toJSON: () => "x".repeat(500) }]],
  ])("never underestimates %s", (_, value) => {
    const bytes = encodedJsonBytes(value);
    expect(encodedJsonFits(value, bytes)).toBe(true);
    expect(encodedJsonFits(value, bytes - 1)).toBe(false);
  });
});
