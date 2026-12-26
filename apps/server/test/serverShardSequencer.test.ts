import { describe, expect, it } from "vite-plus/test";

import { serverShardWeights } from "./serverShardSequencer.ts";

describe("server shard weights", () => {
  const files = [
    { file: "src/parallel.test.ts", project: "isolated" },
    { file: "src/pure.test.ts", project: "pure" },
    { file: "src/serial.test.ts", project: "timing" },
  ];
  const durations = Object.fromEntries(files.map(({ file }) => [file, 200]));

  it("counts timing files in full and pure imports at lower cost", () => {
    expect(serverShardWeights(files, durations)).toEqual([1_050, 300, 4_200]);
  });

  it("uses the current project's median for a new parallel file without dropping it", () => {
    const seen = Array.from({ length: 10 }, (_, i) => ({
      file: `src/${i}.test.ts`,
      project: "isolated",
    }));
    const baseline = Object.fromEntries(seen.map(({ file }) => [file, 120]));
    expect(
      serverShardWeights([...seen, { file: "src/new.test.ts", project: "isolated" }], baseline),
    ).toEqual(Array.from({ length: 11 }, () => 970));
  });

  it("falls back with no profile, stale inventory, unknown project or untimed timing file", () => {
    expect(serverShardWeights(files, undefined)).toBeUndefined();
    expect(serverShardWeights(files.slice(1), durations)).toBeUndefined();
    expect(
      serverShardWeights([...files, { file: "src/new.test.ts", project: "unknown" }], durations),
    ).toBeUndefined();

    const seen = Array.from({ length: 10 }, (_, i) => ({
      file: `src/${i}.test.ts`,
      project: "isolated",
    }));
    const baseline = Object.fromEntries(seen.map(({ file }) => [file, 120]));
    expect(
      serverShardWeights([...seen, { file: "src/new.test.ts", project: "timing" }], baseline),
    ).toBeUndefined();
  });
});
