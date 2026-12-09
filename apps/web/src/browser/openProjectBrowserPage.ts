import type { EnvironmentId } from "@ryco/contracts";

import { normalizeBrowserUrl, projectBrowserKey, useBrowserUi } from "./browserState";
import type { NodeBrowserViewerClient } from "./useBrowserMode";

/** The browser a project's page opens in: the panel's tab kinds (`resolveBrowserMode`). */
export type ProjectBrowserPageTarget =
  | { readonly kind: "native" }
  | { readonly kind: "node"; readonly client: Pick<NodeBrowserViewerClient, "command"> }
  | { readonly kind: "frame" };

/**
 * Opens `url` in a new tab of the project's Browser panel and selects it there, in the desktop
 * app's own tabs, the node's tabs (scoped to the workspace `cwd`), or the panel's frame. A node
 * tab also turns the desktop app's panel to the node's side. Throws when the browser refuses.
 */
export async function openProjectBrowserPage(
  target: ProjectBrowserPageTarget,
  input: {
    readonly environmentId: EnvironmentId | null;
    readonly cwd: string | null;
    readonly url: string;
  },
): Promise<void> {
  const url = normalizeBrowserUrl(input.url);
  const project = projectBrowserKey(input.environmentId, input.cwd);
  const ui = useBrowserUi.getState();
  switch (target.kind) {
    case "native": {
      const api = window.desktopBridge?.browser;
      if (api === undefined) throw new Error("This window has no browser of its own.");
      ui.select(project, await api.open({ url, project }));
      return;
    }
    case "node": {
      const opened = await target.client.command({ type: "open", scope: input.cwd ?? "", url });
      ui.setSide(project, "node");
      if (opened.tab) ui.select(project, opened.tab.id);
      return;
    }
    case "frame":
      ui.openFallback(url, project);
      return;
  }
}
