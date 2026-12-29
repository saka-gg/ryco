import type { NodeBrowserFrameSource } from "@ryco/client-runtime/connection/nodeBrowserFrameSource";
import {
  createClickCounter,
  createNodeBrowserInputQueue,
  keyInput,
  NODE_BROWSER_MAX_VIEWPORT,
  textInputs,
  type NodeBrowserInputQueue,
} from "@ryco/client-runtime/nodeBrowser/viewerInput";
import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import { isUnknownUnionMember } from "@ryco/contracts/base-schemas";
import type {
  NodeBrowserCapability,
  NodeBrowserCommand,
  NodeBrowserStill,
  NodeBrowserTab,
  NodeBrowserViewport,
} from "@ryco/contracts/node-browser";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell } from "../../bridge/source.ts";
import { errorMessageOr } from "../../errorMessage.ts";
import { remoteText, type RemoteText } from "../../i18n/remoteText.ts";
import { createLiveSessions } from "../../remoteScreens/liveSessions.ts";
import type { RemoteFrameKind } from "../../remoteScreens/remoteFrames.ts";
import { createThreadMachine } from "../../remoteScreens/threadMachine.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { browserContract } from "./contract.ts";
import {
  clickEvents,
  handoffTabEnded,
  handoffTabOfRoute,
  nextBrowserStill,
  nodeBrowserUnavailableMessage,
  pagePoint,
  PREVIEW_STILL_INTERVAL_MS,
  PREVIEW_STILL_MAX_HEIGHT,
  PREVIEW_STILL_MAX_WIDTH,
  PREVIEW_STILL_QUALITY,
  previewViewport,
  tabForUrl,
  tabLabel,
  tabsInScope,
  viewportToRestore,
} from "./model/browserPreviewModel.ts";

type PageTopic = (typeof browserContract)["topics"]["page"];
type PageState = PageTopic["state"]["Type"];
type PageParams = PageTopic["params"]["Type"];
type PageAction = (typeof browserContract)["commands"]["act"]["payload"]["Type"]["action"];
type PageKey = (typeof browserContract)["commands"]["key"]["payload"]["Type"]["key"];
type BrowserClient = WsRpcClient["nodeBrowser"];

/** The node renders pages at twice their CSS size; asking for more only costs traffic. */
const FRAME_SCALE = 2;
/** A handed-off tab has the desktop's size, which its first frame tells. */
const HANDOFF_FRAME = { maxWidth: 1_920, maxHeight: 1_200 } as const;
const FRAME_QUALITY = 70;
/** Wheel turns of one drag go to the node at most this often. */
const INPUT_INTERVAL_MS = 16;

/** The keys the phone's keyboard has beside letters, as a browser names them. */
const KEYS = {
  return: { key: "Enter", code: "Enter", keyCode: 13 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
} as const satisfies Record<PageKey, object>;
const NO_MODIFIERS = {
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
} as const;

/** The pictures of one tab, live or as stills. */
interface Pictures {
  readonly client: BrowserClient;
  readonly tabId: string;
  readonly close: () => void;
}

function createPage(core: PhoneCore, params: PageParams) {
  const machine = createThreadMachine(core, params);
  const handoffTabId = handoffTabOfRoute(params.tabId);
  const changes = createCell(0);
  const changed = () => changes.write(changes.read() + 1);
  const show = (kind: RemoteFrameKind, data: Uint8Array | string | null) =>
    core.platform.remoteFrames.show(params.streamId, kind, data);

  let running = false;
  let tabs: ReadonlyArray<NodeBrowserTab> | null = null;
  let capability: NodeBrowserCapability | null = null;
  let listingFailed = false;
  let listing: { readonly client: BrowserClient; readonly stop: () => void } | null = null;
  let chosen: string | null = null;
  /** The address the screen was opened for, until the machine was asked for it. */
  let requested = handoffTabId === null ? params.url : null;
  let opening = false;
  let failure: string | null = null;
  let area: NodeBrowserViewport | null = null;
  let pictures: Pictures | null = null;
  /** The tab whose picture shows, and the page's size in it. */
  let shown: {
    readonly tabId: string;
    readonly cssWidth: number;
    readonly cssHeight: number;
  } | null = null;
  /** A live stream dropped; the last picture is an old one. */
  let recovering = false;
  let ended = false;
  /** The question the page waits with, and how often one was put. */
  let question: { readonly tabId: string; readonly text: string } | null = null;
  let questions = 0;
  let input: {
    readonly client: BrowserClient;
    readonly tabId: string;
    readonly queue: NodeBrowserInputQueue;
  } | null = null;
  const clicks = createClickCounter();

  const client = () => machine.client()?.nodeBrowser ?? null;
  const mutable = () => machine.environment()?.mutationReady === true;
  /** Reading the page needs the connection; acting on it also a machine that takes changes. */
  const acting = () => (mutable() ? client() : null);
  const scoped = () => {
    const scope = machine.workspaceRoot();
    return tabs !== null && scope !== null ? tabsInScope(tabs, scope) : [];
  };
  const selected = (): NodeBrowserTab | null => {
    if (handoffTabId !== null) return null;
    const open = scoped();
    return open.find((tab) => tab.id === chosen) ?? open.at(-1) ?? null;
  };
  const shownTabId = () => handoffTabId ?? selected()?.id ?? null;
  const failureText = (cause: unknown) => errorMessageOr(cause, remoteText()("page.failure"));

  // ── The tab's size ──────────────────────────────────────────────────

  /**
   * The size each tab had before this phone sized it. The node shares tabs between clients (the
   * newest size wins), so the phone gives it back when it stops showing one.
   */
  const sizesBefore = new Map<string, NodeBrowserViewport | null>();
  let sized: {
    readonly client: BrowserClient;
    readonly tabId: string;
    readonly size: NodeBrowserViewport;
  } | null = null;

  const giveSizeBack = () => {
    if (sized === null) return;
    const { client: over, size, tabId } = sized;
    sized = null;
    const restore = viewportToRestore(sizesBefore.get(tabId) ?? null, size);
    if (restore !== null) {
      void over.command({ type: "resize", tabId, ...restore }).catch(() => undefined);
    }
  };

  const fitTab = () => {
    const over = acting();
    const tab = selected();
    if (!running || !machine.inFront() || over === null || tab === null || area === null) {
      if (over !== null || !running) giveSizeBack();
      return;
    }
    if (sized !== null && sized.tabId !== tab.id) giveSizeBack();
    const known = sized;
    if (known !== null && known.client === over && known.size === area) return;
    // The phone's own size, seen again after a pause, is not what the tab had before it.
    const own = known?.size ?? area;
    const { viewport } = tab;
    if (
      !sizesBefore.has(tab.id) ||
      (known === null &&
        viewport !== null &&
        (viewport.width !== own.width || viewport.height !== own.height))
    ) {
      sizesBefore.set(tab.id, viewport);
    }
    sized = { client: over, tabId: tab.id, size: area };
    void over
      .command({ type: "resize", tabId: tab.id, width: area.width, height: area.height })
      .catch(() => undefined);
  };

  // ── Pictures ────────────────────────────────────────────────────────

  const painted = (tabId: string, cssWidth: number, cssHeight: number) => {
    const same =
      shown?.tabId === tabId && shown.cssWidth === cssWidth && shown.cssHeight === cssHeight;
    if (same && !recovering) return;
    shown = { tabId, cssWidth, cssHeight };
    recovering = false;
    changed();
  };

  /** One still after another: for connections without a frame socket. */
  const openStills = (over: BrowserClient, tabId: string): Pictures => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let still: NodeBrowserStill | null = null;
    const read = async () => {
      try {
        const response = await over.read({
          type: "still",
          tabId,
          maxWidth: PREVIEW_STILL_MAX_WIDTH,
          maxHeight: PREVIEW_STILL_MAX_HEIGHT,
          quality: PREVIEW_STILL_QUALITY,
        });
        if (closed) return;
        if (response.type === "still") {
          const next = nextBrowserStill(still, response.still);
          if (next !== still) show("image", next.bytesBase64);
          still = next;
          painted(tabId, next.cssWidth, next.cssHeight);
        }
      } catch (cause) {
        if (closed) return;
        if (tabId === handoffTabId && handoffTabEnded(cause)) {
          ended = true;
          reconcile();
          changed();
          return;
        }
      }
      timer = setTimeout(() => void read(), PREVIEW_STILL_INTERVAL_MS);
    };
    void read();
    return {
      client: over,
      tabId,
      close: () => {
        closed = true;
        if (timer !== null) clearTimeout(timer);
      },
    };
  };

  const openPictures = (over: BrowserClient, tabId: string): Pictures => {
    const open = tabId === handoffTabId ? over.openHandoffFrameSource : over.openFrameSource;
    if (open === undefined) return openStills(over, tabId);
    let closed = false;
    const size = tabId === handoffTabId ? null : area;
    const source: NodeBrowserFrameSource = open(
      {
        tabId,
        quality: FRAME_QUALITY,
        maxWidth: Math.min(
          NODE_BROWSER_MAX_VIEWPORT.width,
          size === null ? HANDOFF_FRAME.maxWidth : size.width * FRAME_SCALE,
        ),
        maxHeight: Math.min(
          NODE_BROWSER_MAX_VIEWPORT.height,
          size === null ? HANDOFF_FRAME.maxHeight : size.height * FRAME_SCALE,
        ),
      },
      {
        onFrame: ({ cssHeight, cssWidth, jpeg }) => {
          if (closed) return;
          show("image", jpeg);
          painted(tabId, cssWidth, cssHeight);
        },
        onReset: () => {
          if (closed || recovering) return;
          recovering = true;
          changed();
        },
        onStop: (stop) => {
          if (closed) return;
          closed = true;
          if (tabId === handoffTabId && (stop.reason === "gone" || stop.reason === "unavailable")) {
            ended = true;
            pictures = null;
          } else {
            // No stream here; the calls may still answer.
            pictures = openStills(over, tabId);
          }
          changed();
        },
      },
    );
    return {
      client: over,
      tabId,
      close: () => {
        closed = true;
        source.close();
      },
    };
  };

  const closePictures = () => {
    pictures?.close();
    pictures = null;
    recovering = false;
  };

  const reconcilePictures = () => {
    const over = client();
    const tabId = shownTabId();
    if (shown !== null && shown.tabId !== tabId) {
      // Another page's picture must not stay under this one's address.
      shown = null;
      show("clear", null);
    }
    const wanted =
      running &&
      machine.inFront() &&
      over !== null &&
      tabId !== null &&
      !ended &&
      // A tab of ours is sized before its first picture.
      (handoffTabId !== null || area !== null) &&
      selected()?.state !== "crashed";
    if (!wanted) return closePictures();
    if (pictures?.client === over && pictures.tabId === tabId) return;
    closePictures();
    pictures = openPictures(over, tabId);
  };

  // ── Tabs ────────────────────────────────────────────────────────────

  const reconcileListing = () => {
    const over = running && machine.inFront() && handoffTabId === null ? client() : null;
    if (listing?.client === over) return;
    listing?.stop();
    listing = null;
    if (over === null) return;
    listingFailed = false;
    listing = {
      client: over,
      stop: over.subscribe(
        (event) => {
          if (isUnknownUnionMember(event)) return;
          if (event.type === "tabs") tabs = event.tabs;
          else capability = event.capability;
          reconcile();
          changed();
        },
        {
          onError: () => {
            listingFailed = true;
            changed();
          },
          onResubscribe: () => {
            listingFailed = false;
            changed();
          },
        },
      ),
    };
  };

  const command = async (next: NodeBrowserCommand): Promise<NodeBrowserTab | null> => {
    const over = acting();
    if (over === null) return null;
    if (failure !== null) {
      failure = null;
      changed();
    }
    try {
      return (await over.command(next)).tab;
    } catch (cause) {
      failure = failureText(cause);
      changed();
      return null;
    }
  };

  /** Shows the tab that has the address already, or opens one. */
  const open = async (url: string) => {
    const scope = machine.workspaceRoot();
    if (scope === null) return;
    const existing = tabForUrl(scoped(), url);
    if (existing !== null) {
      chosen = existing.id;
      reconcile();
      changed();
      if (existing.url !== url) await command({ type: "navigate", tabId: existing.id, url });
      return;
    }
    opening = true;
    changed();
    const tab = await command({ type: "open", scope, url });
    opening = false;
    chosen = tab?.id ?? chosen;
    reconcile();
    changed();
  };

  const openRequested = () => {
    const url = requested;
    if (url === null || !running || tabs === null || acting() === null) return;
    if (machine.workspaceRoot() === null) return;
    requested = null;
    void open(url);
  };

  function reconcile() {
    reconcileListing();
    openRequested();
    fitTab();
    reconcilePictures();
    followQuestion();
  }

  function followQuestion() {
    const tab = selected();
    const next =
      tab === null || tab.dialog === null
        ? null
        : { tabId: tab.id, text: JSON.stringify(tab.dialog) };
    if (next !== null && (next.tabId !== question?.tabId || next.text !== question.text)) {
      questions += 1;
    }
    question = next;
  }

  // ── Input ───────────────────────────────────────────────────────────

  const stopInput = () => {
    input?.queue.stop();
    input = null;
    clicks.reset();
  };

  /** The queue of the shown tab over this connection; null while it can only be looked at. */
  const inputQueue = (): NodeBrowserInputQueue | null => {
    const over = acting();
    const tabId = shownTabId();
    if (over === null || tabId === null || ended || !running) return null;
    if (input?.client === over && input.tabId === tabId) return input.queue;
    stopInput();
    const queue = createNodeBrowserInputQueue({
      send: (events) => over.input({ tabId, events }),
      schedule: (flush) => {
        const timer = setTimeout(flush, INPUT_INTERVAL_MS);
        return () => clearTimeout(timer);
      },
      onError: (cause) => {
        failure = failureText(cause);
        changed();
      },
    });
    input = { client: over, tabId, queue };
    return queue;
  };
  /** The shown page as a picture one wide and one high, which is how the view names its points. */
  const image = () =>
    shown === null || shown.tabId !== shownTabId()
      ? null
      : { cssWidth: shown.cssWidth, cssHeight: shown.cssHeight, viewWidth: 1, viewHeight: 1 };
  const forgetFailure = () => {
    if (failure === null) return;
    failure = null;
    changed();
  };

  // ── What it says ────────────────────────────────────────────────────

  const readCover = (t: RemoteText, tab: NodeBrowserTab | null): PageState["cover"] => {
    const plain = { busy: false, detail: null, action: null };
    if (handoffTabId !== null && ended) {
      return {
        ...plain,
        title: t("handoff.endedTitle"),
        detail: t("handoff.endedDetail"),
        action: { id: "leave", label: t("handoff.back") },
      };
    }
    if (client() === null) {
      return handoffTabId === null
        ? { ...plain, title: t("page.unavailableTitle"), detail: t("page.reconnect") }
        : { ...plain, title: t("handoff.offlineTitle"), detail: t("handoff.offlineDetail") };
    }
    if (handoffTabId === null) {
      if (capability !== null && !capability.available) {
        return {
          ...plain,
          title: t("page.unavailableTitle"),
          detail: nodeBrowserUnavailableMessage(capability, t),
        };
      }
      if (listingFailed) {
        return { ...plain, title: t("page.unavailableTitle"), detail: t("page.reconnect") };
      }
      if (tabs === null) return { ...plain, busy: true, title: t("page.connecting") };
      if (tab === null) {
        return opening || (requested !== null && mutable())
          ? { ...plain, busy: true, title: t("page.opening") }
          : { ...plain, title: t("page.noneTitle"), detail: t("page.noneDetail") };
      }
      const reload = { id: "reload", label: t("page.reload") } as const;
      if (tab.state === "crashed" || tab.error?.code === "crashed") {
        return {
          ...plain,
          title: t("page.crashedTitle"),
          detail: t("page.crashedDetail"),
          action: reload,
        };
      }
      if (tab.error !== null && !tab.loading) {
        return tab.error.code === "blocked-url"
          ? { ...plain, title: t("page.blockedTitle"), detail: tab.error.text }
          : {
              ...plain,
              title: t("page.failedTitle"),
              detail: tab.error.text,
              action: reload,
            };
      }
    }
    if (shown === null) return { ...plain, busy: true, title: t("page.opening") };
    return recovering ? { ...plain, busy: true, title: t("page.reconnecting") } : null;
  };

  const read = (): TopicValue<PageTopic> => {
    const t = remoteText();
    const tab = selected();
    const isHandoff = handoffTabId !== null;
    const cover = readCover(t, tab);
    const connected = client() !== null;
    const title = isHandoff ? t("handoff.title") : tab ? tabLabel(tab, t) : t("browser.preview");
    const readOnly =
      connected && !mutable() && !ended
        ? { text: t(isHandoff ? "handoff.readOnly" : "page.readOnly"), failed: false }
        : null;
    // Only for whoever can answer it.
    const dialog = acting() === null ? null : (tab?.dialog ?? null);
    return {
      state: {
        title,
        isHandoff,
        tabs: scoped().map((entry) => ({
          id: entry.id,
          label: tabLabel(entry, t),
          selected: entry.id === tab?.id,
          closeLabel: t("page.closeTab"),
        })),
        address: tab?.url ?? "",
        hasPage: isHandoff ? !ended : tab !== null,
        canGoBack: tab?.canGoBack === true,
        canGoForward: tab?.canGoForward === true,
        loading: opening || tab?.loading === true,
        tabId: shownTabId(),
        canAct: acting() !== null && !ended && (capability?.available ?? true),
        banner: failure === null ? readOnly : { text: failure, failed: true },
        dialog: dialog && {
          id: questions,
          title: t("page.asks", { host: tabLabel({ title: "", url: tab?.url ?? "" }, t) }),
          message: dialog.type === "beforeunload" ? t("page.leave") : dialog.message,
          promptText: dialog.type === "prompt" ? dialog.defaultValue : null,
          acceptLabel: t("page.ok"),
          dismissLabel: dialog.type === "alert" ? null : t("page.cancel"),
        },
        cover,
        pageLabel: t("page.accessibility", { title }),
        labels: {
          address: t("page.address"),
          addressPlaceholder: t("page.addressPlaceholder"),
          back: t("page.back"),
          forward: t("page.forward"),
          reload: t("page.reload"),
          stop: t("page.stop"),
          keyboard: t("page.keyboard"),
          typing: t("page.typing"),
          tab: t("viewer.tab"),
          done: t("viewer.done"),
          fit: t("viewer.fit"),
          hint: t("page.tapHint"),
        },
      },
      lists: {},
    };
  };

  return {
    read,
    subscribe: changes.subscribe,
    start: () => {
      running = true;
      const stops = [
        machine.retain(),
        machine.subscribe(() => {
          reconcile();
          changed();
        }),
      ];
      reconcile();
      return () => {
        running = false;
        for (const stop of stops) stop();
        stopInput();
        reconcile();
        show("clear", null);
      };
    },
    setViewport: (width: number, height: number) => {
      const next = previewViewport(width, height);
      if (next === null || (area?.width === next.width && area.height === next.height)) return;
      area = {
        width: Math.min(NODE_BROWSER_MAX_VIEWPORT.width, next.width),
        height: Math.min(NODE_BROWSER_MAX_VIEWPORT.height, next.height),
      };
      // The stream is asked for at the page's size.
      if (handoffTabId === null) closePictures();
      reconcile();
    },
    openAddress: async (tabId: string | null, url: string) => {
      const tab = selected();
      if (handoffTabId !== null || tabId !== shownTabId()) return;
      if (tab === null) await open(url);
      else await command({ type: "navigate", tabId: tab.id, url });
    },
    selectTab: (tabId: string) => {
      chosen = tabId;
      failure = null;
      reconcile();
      changed();
    },
    closeTab: async (tabId: string) => {
      if (scoped().some((tab) => tab.id === tabId)) await command({ type: "close", tabId });
    },
    act: async (action: PageAction) => {
      const tab = selected();
      if (tab === null) return;
      const target = { tabId: tab.id };
      if (action === "back") await command({ type: "history", ...target, delta: -1 });
      else if (action === "forward") await command({ type: "history", ...target, delta: 1 });
      else await command({ type: action, ...target });
    },
    answerDialog: async (id: number, accept: boolean, promptText: string | null) => {
      const tab = selected();
      if (tab === null || tab.dialog === null || id !== questions) return;
      await command({
        type: "dialog",
        tabId: tab.id,
        accept,
        ...(accept && promptText !== null && tab.dialog.type === "prompt" ? { promptText } : {}),
      });
      if (failure === null) return;
      // The page still waits.
      questions += 1;
      changed();
    },
    tap: (x: number, y: number) => {
      const page = image();
      const queue = inputQueue();
      if (page === null || queue === null) return;
      forgetFailure();
      const point = pagePoint(page, x, y);
      const count = clicks.count("left", point.x, point.y, Date.now());
      for (const event of clickEvents(point, count)) queue.push(event);
    },
    scroll: (x: number, y: number, dx: number, dy: number) => {
      const page = image();
      if (page === null || (dx === 0 && dy === 0)) return;
      inputQueue()?.push({
        type: "wheel",
        ...pagePoint(page, x, y),
        deltaX: -dx * page.cssWidth,
        deltaY: -dy * page.cssHeight,
        modifiers: 0,
      });
    },
    type: (text: string) => {
      const queue = image() === null ? null : inputQueue();
      if (queue === null) return;
      forgetFailure();
      for (const event of textInputs(text)) queue.push(event);
    },
    key: (key: PageKey) => {
      const queue = image() === null ? null : inputQueue();
      if (queue === null) return;
      forgetFailure();
      for (const action of ["down", "up"] as const) {
        const event = keyInput(action, { ...KEYS[key], ...NO_MODIFIERS });
        if (event !== null) queue.push(event);
      }
    },
  };
}

/** The open pages, by the id of the stream each one draws. */
export function createBrowserPages(core: PhoneCore) {
  const sessions = createLiveSessions<PageTopic, ReturnType<typeof createPage>>();
  return {
    find: sessions.find,
    topic: (params: PageParams): TopicSource<PageTopic> =>
      sessions.topic(params.streamId, () => createPage(core, params)),
  };
}
