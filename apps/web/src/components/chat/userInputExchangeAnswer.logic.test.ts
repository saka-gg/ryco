import { describe, expect, it } from "vite-plus/test";

import { imageChoiceKey } from "./TimelineImages";
import { readExchangeAnswer } from "./userInputExchangeAnswer.logic";

describe("readExchangeAnswer", () => {
  const options = ["Meadow", "Paper", "Night, dimmed"];

  it("finds the options an answer chose", () => {
    expect(readExchangeAnswer({ options, answer: "Paper" }).chosen).toEqual(["Paper"]);
    expect(readExchangeAnswer({ options, answer: "Meadow, Paper" }).chosen).toEqual([
      "Meadow",
      "Paper",
    ]);
    expect(readExchangeAnswer({ options, answer: "Night, dimmed" }).chosen).toEqual([
      "Night, dimmed",
    ]);
  });

  it("keeps an answer in the reader's own words whole", () => {
    expect(readExchangeAnswer({ options, answer: "Meadow, but darker" })).toEqual({
      chosen: [],
      custom: "Meadow, but darker",
    });
    expect(readExchangeAnswer({ options, answer: null })).toEqual({ chosen: [], custom: null });
  });
});

describe("imageChoiceKey", () => {
  it("matches a file name with the option that names it", () => {
    expect(imageChoiceKey("night-dimmed.PNG")).toBe(imageChoiceKey("Night, dimmed"));
    expect(imageChoiceKey("cover_2.webp")).toBe(imageChoiceKey("Cover 2"));
    expect(imageChoiceKey("paper.png")).not.toBe(imageChoiceKey("Paper 2"));
  });
});
