import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { copyProjectRouteParams } from "./projectSettingsModel";
import { openCopyProject } from "./projectSettingsNavigation";

const NODE_A = EnvironmentId.make("node-a");
const NODE_C = EnvironmentId.make("node-c");
it("opens the copy flow from this checkout to the machine picked", () => {
  const params = copyProjectRouteParams(
    { environmentId: NODE_A, projectId: ProjectId.make("p") },
    { environmentId: NODE_C },
  );
  expect(params).toEqual({ environmentId: NODE_A, projectId: "p", targetEnvironmentId: NODE_C });
  const navigate = vi.fn();
  openCopyProject({ navigate }, params);
  expect(navigate).toHaveBeenCalledWith("CopyProject", params);
});
