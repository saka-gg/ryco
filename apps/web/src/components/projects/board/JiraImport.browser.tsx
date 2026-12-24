import "../../../index.css";
import { EnvironmentId, ProjectId } from "@ryco/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";
import { JiraImport } from "./JiraImport";

const { list, session } = vi.hoisted(() => ({
  list: vi.fn(),
  session: { connectedAt: "first", phase: "connected" },
}));
vi.mock("~/hostedHub/capabilities", () => ({ useHostedRpcCapability: () => ({ allowed: true }) }));
vi.mock("~/rpc/wsConnectionState", () => ({ useWsConnectionStatusForEnvironment: () => session }));
vi.mock("~/environments/runtime", () => ({
  requireEnvironmentConnection: () => ({ client: { workItems: { list } } }),
}));

it("previews linked issues only on request, clears previews on disconnect, and copies explicitly", async () => {
  const projectId = ProjectId.make("jira-import");
  list.mockResolvedValue([
    {
      key: "WEB-1",
      title: "Improve card",
      url: "https://example.atlassian.net/browse/WEB-1",
      stateName: "Review",
      assignee: "Ada",
    },
  ]);
  const onCopy = vi.fn();
  const importer = () => (
    <JiraImport
      environmentId={EnvironmentId.make("jira-node")}
      projectId={projectId}
      onCancel={() => {}}
      onCopy={onCopy}
    />
  );
  const screen = await render(importer());
  try {
    expect(list).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Load linked issues" }).click();
    await expect.element(screen.getByText("WEB-1 Improve card")).toBeVisible();
    expect(list).toHaveBeenCalledWith({ projectId, state: "all", limit: 100 });
    expect(onCopy).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: /Copy 1 issue/ }).click();
    expect(onCopy).toHaveBeenCalledTimes(1);
    session.phase = "disconnected";
    await screen.rerender(importer());
    expect(screen.container.textContent).not.toContain("WEB-1");
    await expect.element(screen.getByRole("button", { name: "Load linked issues" })).toBeDisabled();
  } finally {
    session.phase = "connected";
    await screen.unmount();
  }
});
