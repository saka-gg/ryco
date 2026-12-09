/**
 * The preview forward bridge: the renderer asks main to open another environment's localhost
 * address as a tab of this computer's browser, main forwards the port (`LoopbackForwards`) and
 * opens the tab on the forward's local port. A forward lives as long as a tab holds it: when the
 * last tab that opened it closes, its listener closes and every connection it carries ends.
 *
 * Main holds no credentials of the environment. For each connection it asks the Ryco window for
 * a fresh tunnel URL, which the renderer mints from the route it uses now; a URL that is not the
 * tunnel path for the port asked about is not used.
 *
 * @module previewForward/ipc
 */
import * as Crypto from "node:crypto";

import type { DesktopPreviewForwardOpenResult } from "@ryco/contracts";
import {
  forwardedPreviewUrl,
  isPreviewTunnelUrlFor,
  previewLoopbackPort,
} from "@ryco/shared/previewTunnel";
import { ipcMain, type BrowserWindow } from "electron";

import type { EmbeddedComputerBrowser } from "../computerUse/embeddedBrowser.ts";
import { record, textArg } from "../computerUse/native.ts";
import { DESKTOP_PREVIEW_FORWARD_IPC } from "../desktopIpcChannels.ts";
import { LoopbackForwards, PreviewForwardError } from "./loopbackForwards.ts";

const RESOLVE_TIMEOUT_MS = 20_000;

/** What the bridge uses of the project browser. */
export type PreviewForwardBrowser = Pick<EmbeddedComputerBrowser, "onState" | "open" | "command">;

/** What the bridge uses of the Ryco window: who may call, and where requests go. */
export interface PreviewForwardWindow {
  isDestroyed(): boolean;
  readonly webContents: Pick<BrowserWindow["webContents"], "mainFrame" | "send">;
}

export function registerPreviewForwardIpc(
  browser: PreviewForwardBrowser,
  getWindow: () => PreviewForwardWindow | null,
): LoopbackForwards {
  const pendingResolves = new Map<string, (url: string | null) => void>();
  ipcMain.on(DESKTOP_PREVIEW_FORWARD_IPC.resolveReply, (event, raw: unknown) => {
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents) return;
    if (typeof raw !== "object" || raw === null) return;
    const reply = raw as { readonly requestId?: unknown; readonly url?: unknown };
    const requestId = typeof reply.requestId === "string" ? reply.requestId : "";
    const settle = pendingResolves.get(requestId);
    if (!settle) return;
    pendingResolves.delete(requestId);
    settle(typeof reply.url === "string" ? reply.url : null);
  });
  const resolveTunnelUrl = (environmentId: string, port: number) =>
    new Promise<string | null>((resolve) => {
      const window = getWindow();
      if (!window || window.isDestroyed()) return resolve(null);
      const requestId = Crypto.randomUUID();
      const timer = setTimeout(() => {
        pendingResolves.delete(requestId);
        resolve(null);
      }, RESOLVE_TIMEOUT_MS);
      pendingResolves.set(requestId, (url) => {
        clearTimeout(timer);
        resolve(isPreviewTunnelUrlFor(url, port) ? url : null);
      });
      window.webContents.send(DESKTOP_PREVIEW_FORWARD_IPC.resolveRequest, {
        requestId,
        environmentId,
        port,
      });
    });
  const forwards = new LoopbackForwards({ resolveTunnelUrl });
  forwards.onChange((list) => {
    const window = getWindow();
    if (window && !window.isDestroyed()) {
      window.webContents.send(DESKTOP_PREVIEW_FORWARD_IPC.changed, list);
    }
  });
  // A tab holds the forward it opened with; forwards no open tab holds stop. Opens in flight
  // hold theirs until their tab exists.
  const opening = new Set<string>();
  browser.onState((state) => {
    const owners = new Set<string>(opening);
    for (const tab of state.tabs) owners.add(tab.id);
    forwards.retainOwners(owners);
  });

  const handle = (channel: string, run: (input: unknown) => unknown) => {
    ipcMain.handle(channel, (event, input: unknown) => {
      const window = getWindow();
      if (
        !window ||
        window.isDestroyed() ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame
      )
        throw new Error("Port forwarding is available only in the Ryco desktop window.");
      return run(input);
    });
  };
  handle(
    DESKTOP_PREVIEW_FORWARD_IPC.open,
    async (input): Promise<DesktopPreviewForwardOpenResult> => {
      const args = record(input);
      const environmentId = textArg(args, "environmentId", 512);
      const url = textArg(args, "url", 8192);
      const project = textArg(args, "project", 8192);
      const port = previewLoopbackPort(url);
      if (port === null) throw new Error("Only localhost addresses are forwarded.");
      const pending = `opening:${Crypto.randomUUID()}`;
      opening.add(pending);
      try {
        const forward = await forwards.acquire(environmentId, port, pending).catch((error) => {
          // A plain `Error`, so the window shows the reason without the class name.
          throw error instanceof PreviewForwardError ? new Error(error.message) : error;
        });
        const target = forwardedPreviewUrl(url, forward.localPort);
        const existing = args.tab === undefined ? null : textArg(args, "tab", 512);
        let tab: string;
        if (existing === null) {
          tab = (await browser.open(target, false, AbortSignal.timeout(30_000), project)).id;
        } else {
          // The tab holds the forward before it loads from it.
          await forwards.acquire(environmentId, port, existing);
          await browser.command({ action: "navigate", tab: existing, url: target });
          tab = existing;
        }
        await forwards.acquire(environmentId, port, tab);
        return { tab, url: target, forward };
      } finally {
        opening.delete(pending);
        forwards.release(pending);
      }
    },
  );
  handle(DESKTOP_PREVIEW_FORWARD_IPC.list, () => forwards.list());
  handle(DESKTOP_PREVIEW_FORWARD_IPC.stopEnvironment, (input) => {
    forwards.stopEnvironment(textArg({ environmentId: input }, "environmentId", 512));
  });
  return forwards;
}
