import { EnvironmentId } from "@ryco/contracts";
import type { NodeBrowserCommand, NodeBrowserTab } from "@ryco/contracts/node-browser";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { projectBrowserKey, useBrowserUi } from "./browserState";
import { openProjectBrowserPage } from "./openProjectBrowserPage";
import type { NodeBrowserViewerClient } from "./useBrowserMode";

const ENVIRONMENT = EnvironmentId.make("env-open-page");
const CWD = "/work/app";
const PROJECT = projectBrowserKey(ENVIRONMENT, CWD);

const opened: NodeBrowserTab = {
  id: "node-tab",
  scope: CWD,
  url: "http://localhost:5173/",
  title: "",
  loading: true,
  canGoBack: false,
  canGoForward: false,
  state: "live",
  viewport: { width: 1000, height: 500 },
  dialog: null,
  error: null,
};

function nodeClient(tab: NodeBrowserTab | null) {
  const commands: NodeBrowserCommand[] = [];
  const client: Pick<NodeBrowserViewerClient, "command"> = {
    command: async (command) => {
      commands.push(command);
      return { tab };
    },
  };
  return { client, commands };
}

afterEach(() => {
  useBrowserUi.setState({ selected: {}, side: {}, fallback: [] });
});

describe("opening a page in a project's Browser panel", () => {
  it("opens a node tab in the workspace's scope, selects it and turns the panel to the node", async () => {
    useBrowserUi.getState().setSide(PROJECT, "computer");
    const node = nodeClient(opened);
    await openProjectBrowserPage(
      { kind: "node", client: node.client },
      { environmentId: ENVIRONMENT, cwd: CWD, url: "localhost:5173" },
    );
    expect(node.commands).toEqual([{ type: "open", scope: CWD, url: "http://localhost:5173/" }]);
    expect(useBrowserUi.getState().selected[PROJECT]).toBe("node-tab");
    expect(useBrowserUi.getState().side[PROJECT]).toBe("node");
  });

  it("keeps the selection when the node opened no tab", async () => {
    useBrowserUi.getState().select(PROJECT, "earlier");
    const node = nodeClient(null);
    await openProjectBrowserPage(
      { kind: "node", client: node.client },
      { environmentId: ENVIRONMENT, cwd: null, url: "http://localhost:5173/" },
    );
    expect(node.commands).toEqual([{ type: "open", scope: "", url: "http://localhost:5173/" }]);
    // A workspace without a cwd is a different project key; the earlier one is untouched.
    expect(useBrowserUi.getState().selected[PROJECT]).toBe("earlier");
  });

  it("opens and selects a frame tab for the project", async () => {
    await openProjectBrowserPage(
      { kind: "frame" },
      { environmentId: ENVIRONMENT, cwd: CWD, url: "http://localhost:5173/" },
    );
    const [tab] = useBrowserUi.getState().fallback;
    expect(tab).toMatchObject({ project: PROJECT, url: "http://localhost:5173/" });
    expect(useBrowserUi.getState().selected[PROJECT]).toBe(tab?.id);
  });

  it("refuses an address with credentials before reaching any browser", async () => {
    const node = nodeClient(opened);
    await expect(
      openProjectBrowserPage(
        { kind: "node", client: node.client },
        { environmentId: ENVIRONMENT, cwd: CWD, url: "http://user:secret@localhost:5173/" },
      ),
    ).rejects.toThrow(/credentials/u);
    expect(node.commands).toEqual([]);
  });
});
