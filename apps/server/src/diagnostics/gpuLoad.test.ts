import { describe, expect, it } from "vite-plus/test";

import { busiestShare, parseMacGpuLoad } from "./gpuLoad.ts";

describe("gpuLoad", () => {
  it("takes the busiest GPU of a Mac's listing", () => {
    const listing = `
  | "PerformanceStatistics" = {"Tiler Utilization %"=90,"Device Utilization %"=12,"Renderer Utilization %"=80}
  | "PerformanceStatistics" = {"Device Utilization %"=51}`;
    expect(parseMacGpuLoad(listing)).toBe(51);
    expect(parseMacGpuLoad("")).toBeNull();
  });

  it("leaves out what is not a share", () => {
    expect(busiestShare(["7", " 30", null, undefined, "[N/A]", "", "400", "-1"])).toBe(30);
    expect(busiestShare([null, "[N/A]"])).toBeNull();
    expect(busiestShare(["0"])).toBe(0);
  });
});
