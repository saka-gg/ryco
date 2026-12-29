import { normalizeBrowserUrl } from "@ryco/shared/browserUrl";

import { failureOf, implementFeature } from "../../bridge/implement.ts";
import { remoteText } from "../../i18n/remoteText.ts";
import type { PhoneCore } from "../../runtime.ts";
import { browserContract } from "./contract.ts";
import { createBrowserPages } from "./page.ts";
import { createServerLists } from "./servers.ts";

/** A typed address as the browser opens it. Throws a sentence for the field otherwise. */
function parseAddress(typed: string): string {
  try {
    return normalizeBrowserUrl(typed);
  } catch (cause) {
    const text = remoteText()(typed.trim() === "" ? "page.enterAddress" : "page.invalidAddress");
    throw failureOf(browserContract.commands.checkAddress)("invalid", text, cause);
  }
}

export function browserFeature(core: PhoneCore) {
  const servers = createServerLists(core);
  const pages = createBrowserPages(core);
  return implementFeature(browserContract, {
    topics: { servers: servers.topic, page: pages.topic },
    commands: {
      stopServer: async ({ id, ...chat }) => {
        await servers.find(chat)?.stop(id);
        return {};
      },
      checkAddress: ({ text }) => ({ url: parseAddress(text) }),
      setViewport: ({ height, streamId, width }) => {
        pages.find(streamId)?.setViewport(width, height);
        return {};
      },
      openAddress: async ({ streamId, tabId, text }) => {
        const url = parseAddress(text);
        await pages.find(streamId)?.openAddress(tabId, url);
        return {};
      },
      selectTab: ({ streamId, tabId }) => {
        pages.find(streamId)?.selectTab(tabId);
        return {};
      },
      closeTab: async ({ streamId, tabId }) => {
        await pages.find(streamId)?.closeTab(tabId);
        return {};
      },
      act: async ({ action, streamId }) => {
        await pages.find(streamId)?.act(action);
        return {};
      },
      answerDialog: async ({ accept, id, promptText, streamId }) => {
        await pages.find(streamId)?.answerDialog(id, accept, promptText);
        return {};
      },
      tap: ({ streamId, x, y }) => {
        pages.find(streamId)?.tap(x, y);
        return {};
      },
      scroll: ({ dx, dy, streamId, x, y }) => {
        pages.find(streamId)?.scroll(x, y, dx, dy);
        return {};
      },
      type: ({ streamId, text }) => {
        pages.find(streamId)?.type(text);
        return {};
      },
      key: ({ key, streamId }) => {
        pages.find(streamId)?.key(key);
        return {};
      },
    },
  });
}
