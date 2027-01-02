import { ProviderDriverKind } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import { withoutProviderPrefix } from "./providerIconUtils";

describe("withoutProviderPrefix", () => {
  const codex = ProviderDriverKind.make("codex");

  it("leaves GPT out of an OpenAI model's name", () => {
    expect(withoutProviderPrefix("GPT-5.6-Sol", codex)).toBe("5.6 Sol");
    expect(withoutProviderPrefix("GPT-5.3 Codex Spark", codex)).toBe("5.3 Codex Spark");
    expect(withoutProviderPrefix("GPT-5", codex)).toBe("5");
  });

  it("leaves GPT out of a space-separated Codex proxy model name", () => {
    expect(withoutProviderPrefix("GPT 6.2 Sol", codex)).toBe("6.2 Sol");
    expect(withoutProviderPrefix("gpt 6.2 Sol", codex)).toBe("6.2 Sol");
  });

  it("keeps every other name", () => {
    // Where models of several makers share a list, it says whose they are.
    expect(withoutProviderPrefix("GPT-5.6-Sol", ProviderDriverKind.make("copilot"))).toBe(
      "GPT-5.6-Sol",
    );
    expect(withoutProviderPrefix("GPT-OSS", codex)).toBe("GPT-OSS");
    expect(withoutProviderPrefix("my-gpt-5-proxy", codex)).toBe("my-gpt-5-proxy");
  });
});
