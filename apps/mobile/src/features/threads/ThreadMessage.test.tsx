import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

// The thread message renderer, invoked as a plain function with react-native
// mocked (same shape as SettingsHubRouteScreen.test.tsx — no React renderer
// exists in this suite). What it proves: file attachments render a tappable
// row that hands the file, read over its machine's connection, to the share sheet, video file
// attachments render an inline native video row that keeps a share affordance,
// image attachments reserve an aspect-ratio slot only when the server probed
// dimensions, while unknown attachments stay inert. An assistant's HTML render
// shows as the page itself (ThreadHtmlRender) instead of a share row, and a
// turn's settled reply lists the turn's pages at its foot (HtmlRenderCards).
// A message validates its render metadata once, not on every re-render.

const hoisted = vi.hoisted(() => ({
  /** The one `useMemo` slot ThreadMessage has, kept across renders like React keeps it. */
  memo: null as null | { deps: ReadonlyArray<unknown>; value: unknown },
  share: vi.fn(async (_input: unknown) => undefined),
  shareAttachment: vi.fn(async (_reference: unknown) => undefined),
  /** What `useAttachmentFile` answers; null: ready, from the read the hook would make. */
  file: null as null | { status: string; uri?: string },
  openURL: vi.fn(async (_url: string) => true),
  nativeMarkdown: false,
  readWholeMessageText: vi.fn(async (_input: unknown) => "the whole text"),
  /** This build has the read-aloud module. */
  readAloudSupported: false,
  player: {
    replace: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    playing: false,
    duration: 20,
    currentTime: 0,
  },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    // No renderer here: state is its initial value (agent folds start closed).
    useState: <T,>(initial: T | (() => T)) =>
      [typeof initial === "function" ? (initial as () => T)() : initial, () => {}] as const,
    useMemo: <T,>(factory: () => T, deps: ReadonlyArray<unknown>): T => {
      const kept = hoisted.memo;
      if (
        kept !== null &&
        kept.deps.length === deps.length &&
        kept.deps.every((dep, index) => Object.is(dep, deps[index]))
      ) {
        return kept.value as T;
      }
      const value = factory();
      hoisted.memo = { deps, value };
      return value;
    },
  };
});
vi.mock("@ryco/shared/htmlRenderMetadata", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ryco/shared/htmlRenderMetadata")>();
  return { ...actual, htmlRenderOfAttachment: vi.fn(actual.htmlRenderOfAttachment) };
});
vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Alert: { alert: vi.fn() },
  Image: "Image",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Share: { share: hoisted.share },
  View: "View",
}));
vi.mock("expo", () => ({ useEvent: () => null }));
vi.mock("expo-linking", () => ({ openURL: hoisted.openURL }));
vi.mock("expo-video", () => ({
  useVideoPlayer: () => hoisted.player,
  VideoView: "VideoView",
}));
vi.mock("../../components/AppText", () => ({ AppText: "AppText" }));
vi.mock("./AttachmentPreviewModal", () => ({
  AttachmentPreviewModal: "AttachmentPreviewModal",
  canPreviewAttachment: () => false,
}));
vi.mock("../../components/AppSymbol", () => ({ SymbolView: "SymbolView" }));
vi.mock("../../components/CopyTextButton", () => ({ CopyTextButton: "CopyTextButton" }));
vi.mock("@ryco/mobile-core/features/settings/model/appearancePreferences", () => ({
  resolveNativeMarkdownTypography: () => ({
    fontSize: 16,
    lineHeight: 22,
    headingFontSizes: {},
  }),
}));
vi.mock("../../lib/useFontFamily", () => ({ useFontFamily: () => "DMSans-Regular" }));
vi.mock("../../lib/useThemeColor", () => ({ useThemeColor: () => "#ffffff" }));
vi.mock("../settings/appearance/useScaledTextRole", () => ({
  useScaledTextRole: () => ({ fontSize: 16 }),
}));
vi.mock("../../native/SelectableMarkdownText", () => ({
  hasNativeSelectableMarkdownText: () => hoisted.nativeMarkdown,
  SelectableMarkdownText: "SelectableMarkdownText",
}));
vi.mock("./MessageTextPreview", () => ({
  MessageTextPreviewControl: "MessageTextPreviewControl",
  readWholeMessageText: hoisted.readWholeMessageText,
}));
vi.mock("./ThreadHtmlRender", () => ({ ThreadHtmlRender: "ThreadHtmlRender" }));
vi.mock("../readAloud/ReadAloudControls", () => ({ ReadAloudControls: "ReadAloudControls" }));
vi.mock("../readAloud/readAloud", () => ({
  readAloudSupported: () => hoisted.readAloudSupported,
  readAloudMessageKey: (environment: string, thread: string, message: string) =>
    `${environment}:${thread}\n${message}`,
}));
// Attachments are read over the machine's own connection into a local file
// (attachmentFiles.ts); here the read is already done unless a test says so.
vi.mock("./attachmentFiles", () => ({ ATTACHMENT_FILE_AUTO_LOAD_MAX_BYTES: 12 * 1024 * 1024 }));
vi.mock("./attachmentShare", () => ({ shareAttachment: hoisted.shareAttachment }));
vi.mock("./useAttachmentFile", () => ({
  useAttachmentFile: (input: { reference: { attachmentId: string } | null; uri?: string }) =>
    hoisted.file ??
    (input.uri !== undefined
      ? { status: "ready", uri: input.uri }
      : { status: "ready", uri: `file:///cache/${input.reference?.attachmentId}` }),
}));
vi.mock("./HtmlRenderCards", () => ({ HtmlRenderCards: "HtmlRenderCards" }));
vi.mock("./ImageGalleryModal", () => ({
  useImageGallery: () => ({ open: () => {}, modal: null }),
}));

import { ThreadMessage } from "./ThreadMessage";
import { EDIT_FROM_HERE_COPY, UNDO_FILE_CHANGES_COPY } from "@ryco/client-runtime/state/session";
import {
  THREAD_FORK_COPY,
  type ChatAttachment,
  type ChatMessage,
} from "@ryco/client-runtime/state/threads";
import {
  appendTerminalContextsToPrompt,
  composeOutgoingPrompt,
  createBrowserElementReference,
} from "@ryco/client-runtime/state/composer";
import { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";
import { htmlRenderOfAttachment } from "@ryco/shared/htmlRender";
import {
  createQuoteCitation,
  expandQuoteCitations,
  serializeQuoteCitation,
} from "@ryco/shared/quoteCitations";
import type { TurnHtmlRender } from "@ryco/mobile-core/features/thread/model/threadActivityFold";

const environmentId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");

function isElement(value: unknown): value is ReactElement {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    "props" in value &&
    !Array.isArray(value)
  );
}

const MAX_WALK_DEPTH = 24;

function walkTree(node: unknown, visit: (element: ReactElement) => void, depth = 0): void {
  // A mapped list is an array among the children.
  if (Array.isArray(node)) {
    for (const child of node) walkTree(child, visit, depth + 1);
    return;
  }
  if (!isElement(node) || depth > MAX_WALK_DEPTH) return;
  visit(node);
  if (typeof node.type === "function") {
    walkTree((node.type as (props: unknown) => unknown)(node.props), visit, depth + 1);
    return;
  }
  const children = (node.props as { children?: unknown }).children;
  if (Array.isArray(children)) {
    for (const child of children) walkTree(child, visit, depth + 1);
  } else {
    walkTree(children, visit, depth + 1);
  }
}

function collectElements(
  tree: ReactElement,
  predicate: (element: ReactElement) => boolean,
): ReactElement[] {
  const found: ReactElement[] = [];
  walkTree(tree, (element) => {
    if (predicate(element)) found.push(element);
  });
  return found;
}

function findPressables(tree: ReactElement | null): ReactElement[] {
  if (tree === null) return [];
  return collectElements(tree, (element) => element.type === "Pressable");
}

function pressableLabel(pressable: ReactElement): string | undefined {
  return (pressable.props as { accessibilityLabel?: string }).accessibilityLabel;
}

function renderMessage(
  attachments: ChatAttachment[],
  overrides: Partial<Pick<ChatMessage, "role" | "text" | "streaming" | "textPreview">> = {},
): ReactElement {
  return ThreadMessage({
    environmentId,
    threadId,
    message: {
      id: "m-1",
      role: "user",
      text: "here",
      attachments,
      streaming: false,
      ...overrides,
    } as unknown as ChatMessage,
  });
}

beforeEach(() => {
  hoisted.memo = null;
  hoisted.nativeMarkdown = false;
  hoisted.readAloudSupported = false;
  hoisted.readWholeMessageText.mockClear();
  hoisted.openURL.mockClear();
  vi.mocked(htmlRenderOfAttachment).mockClear();
});

describe("ThreadMessage links", () => {
  it("opens only web links from an agent's message, like the pull request screens", () => {
    hoisted.nativeMarkdown = true;
    const tree = renderMessage([], {
      role: "assistant",
      text: "See [docs](https://example.test).",
    });
    const markdown = collectElements(tree, (element) => element.type === "SelectableMarkdownText");
    const onLinkPress = (markdown[0]?.props as { onLinkPress?: (href: string) => void })
      .onLinkPress;
    expect(onLinkPress).toBeDefined();
    // One tap on any of these would act for the reader: call, text, another
    // app's deep link, one of Ryco's own routes, a script.
    for (const href of [
      "tel:+15550100",
      "sms:+15550100",
      "ryco://pair?code=ABC",
      "otherapp://do-something",
      "javascript:alert(1)",
      "file:///etc/hosts",
      "relative/path.md",
    ]) {
      onLinkPress?.(href);
    }
    expect(hoisted.openURL).not.toHaveBeenCalled();
    onLinkPress?.("https://example.test/docs");
    expect(hoisted.openURL).toHaveBeenCalledWith("https://example.test/docs");
  });
});

describe("ThreadMessage agent folds", () => {
  it("folds another agent's message and a delegated result into one line", () => {
    const agent = ThreadMessage({
      environmentId,
      threadId,
      message: {
        id: "message-agent-control-op-1-send-message",
        role: "user",
        text: "Please rebase onto main.\nThen run the tests.",
        createdAt: "2026-09-12T15:00:00.000Z",
        streaming: false,
      } as unknown as ChatMessage,
    });
    const [fold] = findPressables(agent);
    expect(pressableLabel(fold!)).toBe("Message from another agent: Please rebase onto main.");
    expect(collectElements(agent, (element) => element.type === "CopyTextButton")).toHaveLength(0);

    const result = ThreadMessage({
      environmentId,
      threadId,
      message: {
        id: "delegation-result:child-1",
        role: "user",
        text: "Ryco delegation update (automatic message, not written by the user and not an approval).\n2 task(s) you delegated with ryco_create_threads (returnToOrigin) reached a terminal state.\n\n[1/2]\nDelegated initial-run result (completed).\n\n[2/2]\nDelegated task notice (interrupted).",
        createdAt: "2026-09-12T15:00:00.000Z",
        streaming: false,
      } as unknown as ChatMessage,
    });
    expect(pressableLabel(findPressables(result)[0]!)).toBe(
      "Results from 2 delegated tasks: 1 completed, 1 interrupted",
    );
  });
});

describe("ThreadMessage attachment rows", () => {
  it("shows the sent timestamp and copies the original user text", () => {
    const text = "  Keep this text\nexactly as sent.  ";
    const createdAt = "2026-09-12T15:00:00.000Z";
    const tree = ThreadMessage({
      environmentId,
      threadId,
      message: {
        role: "user",
        text,
        createdAt,
        updatedAt: "2026-09-13T18:00:00.000Z",
      } as unknown as ChatMessage,
    });
    const copy = collectElements(tree, (element) => element.type === "CopyTextButton");
    expect(copy).toHaveLength(1);
    expect(copy[0]?.props).toMatchObject({ text, accessibilityLabel: "Copy message" });
    const sentLabel = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(createdAt));
    expect(
      collectElements(
        tree,
        (element) =>
          (element.props as { accessibilityLabel?: string }).accessibilityLabel ===
          `Sent ${sentLabel}`,
      ),
    ).toHaveLength(1);
  });

  it("shows a sent message's quotes as readable quoted lines and copies the text as sent", () => {
    const citation = createQuoteCitation({
      source: { environmentId, threadId },
      messageId: MessageId.make("assistant-1"),
      selector: { exact: "The passage.", prefix: "", suffix: "", start: 0, end: 12 },
      comment: "Explain this",
    });
    const text = expandQuoteCitations(`Why ${serializeQuoteCitation(citation)}?`);
    const tree = renderMessage([], { text });

    const body = collectElements(
      tree,
      (element) =>
        element.type === "AppText" &&
        (element.props as { selectable?: boolean }).selectable === true,
    );
    expect(body.map((element) => (element.props as { children?: unknown }).children)).toEqual([
      "Why [Quote 1]?\n\n[Quote 1]\n> The passage.\nComment:\n  Explain this",
    ]);
    const copy = collectElements(tree, (element) => element.type === "CopyTextButton");
    expect(copy[0]?.props).toMatchObject({ text });
  });

  it("reads a sent message's quotes when terminal context follows them", () => {
    const citation = createQuoteCitation({
      source: { environmentId, threadId },
      messageId: MessageId.make("assistant-1"),
      selector: { exact: "The passage.", prefix: "", suffix: "", start: 0, end: 12 },
    });
    // The send order: quotes expand first, terminal context is appended after.
    const text = appendTerminalContextsToPrompt(
      expandQuoteCitations(`Explain ${serializeQuoteCitation(citation)}`),
      [{ terminalId: "t-1", terminalLabel: "Terminal 1", lineStart: 1, lineEnd: 1, text: "ok" }],
    );
    const tree = renderMessage([], { text });

    const [body] = collectElements(
      tree,
      (element) =>
        element.type === "AppText" &&
        (element.props as { selectable?: boolean }).selectable === true,
    ).map((element) => String((element.props as { children?: unknown }).children));
    // The terminal context shows as a chip of its own, not in the body.
    expect(body).toBe("Explain [Quote 1]\n\n[Quote 1]\n> The passage.");
    expect(body).not.toContain("assistant_quotes");
    expect(body).not.toContain("ryco-quote:");
  });

  it("does not add user-message controls to assistant messages", () => {
    const tree = ThreadMessage({
      environmentId,
      threadId,
      message: {
        role: "assistant",
        text: "Reply",
        createdAt: "2026-09-12T15:00:00.000Z",
      } as unknown as ChatMessage,
    });
    expect(collectElements(tree, (element) => element.type === "CopyTextButton")).toHaveLength(0);
    expect(
      collectElements(
        tree,
        (element) =>
          (element.props as { accessibilityLabel?: string }).accessibilityLabel?.startsWith(
            "Sent ",
          ) === true,
      ),
    ).toHaveLength(0);
  });

  beforeEach(() => {
    hoisted.share.mockClear();
    hoisted.shareAttachment.mockClear();
    hoisted.file = null;
  });

  const referenceOf = (attachmentId: string, name: string, sizeBytes: number) => ({
    environmentId,
    threadId,
    messageId: "m-1",
    attachmentId,
    name,
    sizeBytes,
  });

  it("renders audio playback controls and a share fallback", () => {
    const tree = renderMessage([
      {
        type: "file",
        id: "audio",
        name: "voice.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 30,
        previewUrl: "http://node.local/attachments/audio",
      },
    ]);
    const buttons = findPressables(tree);
    const play = buttons.find((button) => pressableLabel(button) === "Play audio");
    expect(play).toBeDefined();
    (play!.props as { onPress: () => void }).onPress();
    expect(hoisted.player.play).toHaveBeenCalledTimes(1);
    expect(buttons.some((button) => pressableLabel(button) === "Share voice.mp3")).toBe(true);
  });

  it("renders a tappable row for a file attachment that shares the file read over its machine", async () => {
    const tree = renderMessage([
      {
        type: "file",
        id: "att-1",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 2048,
      },
    ]);

    const pressables = findPressables(tree);
    const openRow = pressables.find((p) => pressableLabel(p) === "Open report.pdf");
    expect(openRow).toBeDefined();

    (openRow!.props as { onPress: () => void }).onPress();
    // No URL is involved: the share goes through the machine's own connection.
    expect(hoisted.shareAttachment).toHaveBeenCalledWith(referenceOf("att-1", "report.pdf", 2048));
    expect(hoisted.share).not.toHaveBeenCalled();
  });

  it("renders an unknown attachment without a tappable row", () => {
    const tree = renderMessage([
      {
        type: "future-kind",
        name: "mystery",
        mimeType: "application/x-mystery",
        sizeBytes: 12,
      },
    ]);
    expect(findPressables(tree)).toHaveLength(0);
  });

  it("shows an image read over its machine, and a placeholder while it loads", () => {
    const image = {
      type: "image",
      id: "att-2",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 2048,
    } as const;
    const ready = collectElements(renderMessage([image]), (element) => element.type === "Image");
    expect((ready[0]!.props as { source: unknown }).source).toEqual({
      uri: "file:///cache/att-2",
    });

    hoisted.file = { status: "loading" };
    const loading = renderMessage([image]);
    expect(collectElements(loading, (element) => element.type === "Image")).toHaveLength(0);
    expect(findPressables(loading)[0]!.props).toMatchObject({
      accessibilityLabel: "Loading shot.png",
      disabled: true,
    });

    hoisted.file = { status: "failed" };
    expect(findPressables(renderMessage([image]))[0]!.props).toMatchObject({
      accessibilityLabel: "shot.png could not be loaded. Try again",
    });
  });

  it("renders an image attachment that opens the full-screen gallery", () => {
    const tree = renderMessage([
      {
        type: "image",
        id: "att-2",
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 2048,
        previewUrl: "http://node.local/attachments/att-2",
      },
    ]);
    const pressables = findPressables(tree);
    expect(pressables).toHaveLength(1);
    expect(pressables[0]!.props).toMatchObject({
      accessibilityRole: "imagebutton",
      accessibilityLabel: "shot.png, open full screen",
    });
  });

  it("reserves an aspect-ratio slot for an image with probed dimensions", () => {
    const tree = renderMessage([
      {
        type: "image",
        id: "att-2",
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 2048,
        previewUrl: "http://node.local/attachments/att-2",
        width: 640,
        height: 480,
      },
    ]);
    const images = collectElements(tree, (element) => element.type === "Image");
    expect(images).toHaveLength(1);
    const style = (images[0]!.props as { style?: Record<string, number> }).style;
    expect(style).toEqual({ width: 144, aspectRatio: 640 / 480 });
  });

  it("keeps the fixed-size image slot when dimensions are absent", () => {
    const tree = renderMessage([
      {
        type: "image",
        id: "att-2",
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 2048,
        previewUrl: "http://node.local/attachments/att-2",
      },
    ]);
    const images = collectElements(tree, (element) => element.type === "Image");
    expect(images).toHaveLength(1);
    expect((images[0]!.props as { style?: unknown }).style).toBeUndefined();
  });

  it("renders an inline video row with native controls and a share affordance", async () => {
    const tree = renderMessage([
      {
        type: "file",
        id: "att-3",
        name: "demo.mp4",
        mimeType: "video/mp4",
        sizeBytes: 4096,
      },
    ]);

    const videoViews = collectElements(tree, (element) => element.type === "VideoView");
    expect(videoViews).toHaveLength(1);
    expect((videoViews[0]!.props as { player: unknown }).player).toBe(hoisted.player);
    expect((videoViews[0]!.props as { nativeControls?: boolean }).nativeControls).toBe(true);

    const openRow = findPressables(tree).find((p) => pressableLabel(p) === "Open demo.mp4");
    expect(openRow).toBeDefined();
    (openRow!.props as { onPress: () => void }).onPress();
    expect(hoisted.shareAttachment).toHaveBeenCalledWith(referenceOf("att-3", "demo.mp4", 4096));
  });

  it("offers to load a video until its file is read", () => {
    hoisted.file = { status: "idle" };
    const tree = renderMessage([
      { type: "file", id: "att-3", name: "demo.mp4", mimeType: "video/mp4", sizeBytes: 4096 },
    ]);
    expect(collectElements(tree, (element) => element.type === "VideoView")).toHaveLength(0);
    expect(findPressables(tree).some((p) => pressableLabel(p) === "Load demo.mp4")).toBe(true);
  });

  it("falls back to a 16:9 video slot when dimensions are unknown", () => {
    const tree = renderMessage([
      {
        type: "file",
        id: "att-3",
        name: "demo.mp4",
        mimeType: "video/mp4",
        sizeBytes: 4096,
        previewUrl: "http://node.local/attachments/att-3",
      },
    ]);
    const videoViews = collectElements(tree, (element) => element.type === "VideoView");
    expect(videoViews).toHaveLength(1);
    const slots = collectElements(
      tree,
      (element) =>
        element.type === "View" &&
        typeof (element.props as { style?: { aspectRatio?: number } }).style?.aspectRatio ===
          "number",
    );
    expect(slots).toHaveLength(1);
    expect((slots[0]!.props as { style: { aspectRatio: number } }).style.aspectRatio).toBeCloseTo(
      16 / 9,
    );
  });

  it("uses probed dimensions for the video slot when present", () => {
    const tree = renderMessage([
      {
        type: "file",
        id: "att-3",
        name: "demo.mp4",
        mimeType: "video/mp4",
        sizeBytes: 4096,
        previewUrl: "http://node.local/attachments/att-3",
        width: 1920,
        height: 1080,
      },
    ]);
    const slots = collectElements(
      tree,
      (element) =>
        element.type === "View" &&
        typeof (element.props as { style?: { aspectRatio?: number } }).style?.aspectRatio ===
          "number",
    );
    expect(slots).toHaveLength(1);
    expect((slots[0]!.props as { style: { aspectRatio: number } }).style.aspectRatio).toBeCloseTo(
      1920 / 1080,
    );
  });

  it("keeps a non-video file attachment out of the video rows", () => {
    const tree = renderMessage([
      {
        type: "file",
        id: "att-1",
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 2048,
        previewUrl: "http://node.local/attachments/att-1",
      },
    ]);
    expect(collectElements(tree, (element) => element.type === "VideoView")).toHaveLength(0);
    expect(findPressables(tree).find((p) => pressableLabel(p) === "Open report.pdf")).toBeDefined();
  });
});

describe("ThreadMessage sent contexts", () => {
  function textOf(tree: ReactElement): string[] {
    return collectElements(tree, (element) => element.type === "AppText").flatMap((element) => {
      const children = (element.props as { children?: unknown }).children;
      return typeof children === "string" ? [children] : [];
    });
  }

  const sent = [
    "Why does this run twice?",
    "",
    "<file_context>",
    "- src/app.ts lines 12-13 (new version):",
    "  comment: Looks wrong",
    "  12 | for (const item of items) {",
    "  13 |   run(item);",
    "</file_context>",
    "",
    "<terminal_context>",
    "- Terminal 1 line 4:",
    "  4 | error: boom",
    "</terminal_context>",
  ].join("\n");

  it("shows the typed text, with the file references and terminal output as chips", () => {
    const tree = renderMessage([], { text: sent });
    const texts = textOf(tree);
    expect(texts).toContain("Why does this run twice?");
    expect(texts).toContain("app.ts:12-13");
    expect(texts).toContain("Looks wrong");
    expect(texts).toContain("Terminal 1 line 4");
    expect(texts.some((text) => text.includes("<file_context>"))).toBe(false);
    expect(
      collectElements(
        tree,
        (element) =>
          (element.props as { accessibilityLabel?: string }).accessibilityLabel ===
          "src/app.ts lines 12-13 (new version): Looks wrong",
      ),
    ).toHaveLength(1);
  });

  it("still copies the message exactly as sent", () => {
    const tree = renderMessage([], { text: sent });
    const copy = collectElements(tree, (element) => element.type === "CopyTextButton");
    expect(copy[0]?.props).toMatchObject({ text: sent });
  });

  it("shows a picked page element as a chip with its note", () => {
    const element = createBrowserElementReference({
      url: "http://localhost:3000/settings",
      pageTitle: "Settings",
      selector: "#save",
      tagName: "button",
      role: "button",
      name: "Save changes",
      text: "Save changes",
      box: { x: 1, y: 2, width: 3, height: 4 },
      comment: "Make it primary",
    })!;
    const text = composeOutgoingPrompt({ prompt: "Restyle this", fileReferences: [element] });
    const tree = renderMessage([], { text });
    const texts = textOf(tree);
    expect(texts).toContain("Restyle this");
    expect(texts).toContain('button "Save changes"');
    expect(texts).toContain("Make it primary");
    expect(texts.some((entry) => entry.includes("<browser_context>"))).toBe(false);
    expect(
      collectElements(
        tree,
        (element) =>
          (element.props as { accessibilityLabel?: string }).accessibilityLabel ===
          'button "Save changes" on localhost:3000/settings: Make it primary',
      ),
    ).toHaveLength(1);
    expect(
      collectElements(
        tree,
        (element) =>
          element.type === "SymbolView" && (element.props as { name?: string }).name === "globe",
      ),
    ).toHaveLength(1);
  });

  it("leaves a block that does not parse as text, and an assistant's reply untouched", () => {
    const typed = "See\n\n<file_context>\nnot a reference\n</file_context>";
    expect(textOf(renderMessage([], { text: typed }))).toContain(typed);
    const reply = renderMessage([], { role: "assistant", text: sent });
    expect(textOf(reply)).not.toContain("app.ts:12-13");
  });
});

describe("ThreadMessage HTML renders", () => {
  const render: ChatAttachment = {
    type: "file",
    id: "thread-1-abc-html",
    name: "Bundle size.html",
    mimeType: "text/html",
    sizeBytes: 4096,
    previewUrl: "http://node.local/attachments/thread-1-abc-html",
    htmlRender: { title: "Bundle size", height: 420 },
  };

  beforeEach(() => {
    hoisted.share.mockClear();
    hoisted.shareAttachment.mockClear();
    hoisted.file = null;
  });

  it("shows an assistant's render as the page, not a share row", () => {
    const tree = renderMessage([render], { role: "assistant", text: " " });
    const renders = collectElements(tree, (element) => element.type === "ThreadHtmlRender");
    expect(renders).toHaveLength(1);
    expect(renders[0]?.props).toMatchObject({
      environmentId,
      threadId,
      messageId: "m-1",
      attachment: render,
      htmlRender: { title: "Bundle size", height: 420 },
    });
    expect(findPressables(tree)).toHaveLength(0);
    expect(collectElements(tree, (element) => element.type === "ScrollView")).toHaveLength(0);
    expect(hoisted.share).not.toHaveBeenCalled();
  });

  it("drops the placeholder body of an attachment delivery", () => {
    const tree = renderMessage([render], { role: "assistant", text: " " });
    expect(collectElements(tree, (element) => element.type === "AppText")).toHaveLength(0);
  });

  it("keeps a real reply next to the render", () => {
    const tree = renderMessage([render], { role: "assistant", text: "Here it is" });
    const texts = collectElements(tree, (element) => element.type === "AppText");
    expect(
      texts.some((text) => (text.props as { children?: unknown }).children === "Here it is"),
    ).toBe(true);
    expect(collectElements(tree, (element) => element.type === "ThreadHtmlRender")).toHaveLength(1);
  });

  it("keeps the other attachments of the message in their own rows", () => {
    const tree = renderMessage(
      [
        render,
        {
          type: "file",
          id: "att-1",
          name: "report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 2048,
          previewUrl: "http://node.local/attachments/att-1",
        },
      ],
      { role: "assistant", text: " " },
    );
    expect(collectElements(tree, (element) => element.type === "ThreadHtmlRender")).toHaveLength(1);
    expect(findPressables(tree).map(pressableLabel)).toEqual(["Open report.pdf"]);
  });

  it("leaves an HTML file without render metadata as a file row", () => {
    const tree = renderMessage(
      [
        {
          type: "file",
          id: "att-4",
          name: "page.html",
          mimeType: "text/html",
          sizeBytes: 4096,
          previewUrl: "http://node.local/attachments/att-4",
        },
      ],
      { role: "assistant", text: " " },
    );
    expect(collectElements(tree, (element) => element.type === "ThreadHtmlRender")).toHaveLength(0);
    expect(findPressables(tree).map(pressableLabel)).toEqual(["Open page.html"]);
  });

  it("validates a render's metadata once, and not again while the message is unchanged", () => {
    // Fresh objects: reads are remembered per attachment object across tests.
    const page = { ...render } as ChatAttachment;
    const pdf: ChatAttachment = {
      type: "file",
      id: "att-1",
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048,
      previewUrl: "http://node.local/attachments/att-1",
    };
    const message = {
      id: "m-1",
      role: "assistant",
      text: " ",
      attachments: [page, pdf],
      streaming: false,
    } as unknown as ChatMessage;
    const validationsOf = (attachment: ChatAttachment) =>
      vi.mocked(htmlRenderOfAttachment).mock.calls.filter(([input]) => input === attachment).length;

    ThreadMessage({ environmentId, threadId, message });
    expect(validationsOf(page)).toBe(1);
    expect(validationsOf(pdf)).toBe(1);

    // The feed re-renders the row as another message streams.
    const tree = ThreadMessage({ environmentId, threadId, message });
    expect(validationsOf(page)).toBe(1);
    expect(validationsOf(pdf)).toBe(1);
    expect(collectElements(tree, (element) => element.type === "ThreadHtmlRender")).toHaveLength(1);
    expect(findPressables(tree).map(pressableLabel)).toEqual(["Open report.pdf"]);
  });

  it("never runs a page attached to a user message", () => {
    const tree = renderMessage([render], { role: "user", text: "look" });
    expect(collectElements(tree, (element) => element.type === "ThreadHtmlRender")).toHaveLength(0);
    expect(findPressables(tree).map(pressableLabel)).toEqual(["Open Bundle size.html"]);
  });
});

describe("ThreadMessage page cards", () => {
  const turnHtmlRenders: ReadonlyArray<TurnHtmlRender> = [
    {
      messageId: MessageId.make("render-1"),
      attachment: {
        type: "file",
        id: "thread-1-abc-html",
        name: "Bundle size.html",
        mimeType: "text/html",
        sizeBytes: 4096,
        htmlRender: { title: "Bundle size", height: 420 },
      },
      htmlRender: { title: "Bundle size", height: 420 },
    },
  ];

  function renderReply(role: "assistant" | "user", renders = turnHtmlRenders) {
    return ThreadMessage({
      environmentId,
      threadId,
      message: { id: "m-1", role, text: "Here is the breakdown.", streaming: false } as never,
      turnHtmlRenders: renders,
    });
  }

  it("lists the turn's pages under the reply's text", () => {
    const tree = renderReply("assistant");
    const cards = collectElements(tree, (element) => element.type === "HtmlRenderCards");
    expect(cards).toHaveLength(1);
    expect(cards[0]?.props).toEqual({ environmentId, threadId, renders: turnHtmlRenders });
    // The cards close the reply: they come after its text.
    const order: string[] = [];
    walkTree(tree, (element) => {
      if (element.type === "HtmlRenderCards") order.push("cards");
      if ((element.props as { children?: unknown }).children === "Here is the breakdown.") {
        order.push("text");
      }
    });
    expect(order).toEqual(["text", "cards"]);
  });

  it("lists nothing without pages, and never under a user's message", () => {
    expect(
      collectElements(
        renderReply("assistant", []),
        (element) => element.type === "HtmlRenderCards",
      ),
    ).toHaveLength(0);
    expect(
      collectElements(
        ThreadMessage({
          environmentId,
          threadId,
          message: { id: "m-1", role: "assistant", text: "Hi", streaming: false } as never,
        }),
        (element) => element.type === "HtmlRenderCards",
      ),
    ).toHaveLength(0);
    expect(
      collectElements(renderReply("user"), (element) => element.type === "HtmlRenderCards"),
    ).toHaveLength(0);
  });
});

describe("ThreadMessage fork affordance", () => {
  const reply = {
    id: "m-1",
    role: "assistant",
    text: "Done: the parser is split.",
    streaming: false,
    turnId: "turn-1",
  } as unknown as ChatMessage;

  function forkButtons(tree: ReactElement): ReactElement[] {
    return findPressables(tree).filter(
      (pressable) => pressableLabel(pressable) === THREAD_FORK_COPY.action,
    );
  }

  it("shows an explicit Fork from here button under a forkable reply", () => {
    const onForkFromHere = vi.fn();
    const tree = ThreadMessage({ environmentId, threadId, message: reply, onForkFromHere });
    const buttons = forkButtons(tree);
    expect(buttons).toHaveLength(1);
    expect((buttons[0]!.props as { accessibilityRole?: string }).accessibilityRole).toBe("button");
    // A footer button, not a long press on the reply (which would fight text selection).
    expect(
      collectElements(
        tree,
        (element) => (element.props as { onLongPress?: unknown }).onLongPress !== undefined,
      ),
    ).toHaveLength(0);
    (buttons[0]!.props as { onPress: () => void }).onPress();
    expect(onForkFromHere).toHaveBeenCalledTimes(1);
  });

  it("shows nothing on a reply the screen did not mark forkable", () => {
    expect(forkButtons(ThreadMessage({ environmentId, threadId, message: reply }))).toHaveLength(0);
  });

  it("never offers forking from a user message", () => {
    const tree = ThreadMessage({
      environmentId,
      threadId,
      message: { ...reply, role: "user" } as ChatMessage,
      onForkFromHere: vi.fn(),
    });
    expect(forkButtons(tree)).toHaveLength(0);
    expect(collectElements(tree, (element) => element.type === "CopyTextButton")).toHaveLength(1);
  });
});

describe("ThreadMessage Edit from here", () => {
  const sent = {
    id: "m-1",
    role: "user",
    text: "Split the parser",
    streaming: false,
    createdAt: "2026-10-22T10:00:00.000Z",
  } as unknown as ChatMessage;

  function editButtons(tree: ReactElement): ReactElement[] {
    return findPressables(tree).filter(
      (pressable) => pressableLabel(pressable) === EDIT_FROM_HERE_COPY.action,
    );
  }

  it("shows the button under a sent message the screen marked editable", () => {
    const onEditFromHere = vi.fn();
    const buttons = editButtons(
      ThreadMessage({ environmentId, threadId, message: sent, onEditFromHere }),
    );
    expect(buttons).toHaveLength(1);
    (buttons[0]!.props as { onPress: () => void }).onPress();
    expect(onEditFromHere).toHaveBeenCalledTimes(1);
  });

  it("shows nothing otherwise, and never under a reply", () => {
    expect(editButtons(ThreadMessage({ environmentId, threadId, message: sent }))).toHaveLength(0);
    expect(
      editButtons(
        ThreadMessage({
          environmentId,
          threadId,
          message: { ...sent, role: "assistant" } as ChatMessage,
          onEditFromHere: vi.fn(),
        }),
      ),
    ).toHaveLength(0);
  });
});

describe("ThreadMessage Undo file changes", () => {
  const reply = {
    id: "m-1",
    role: "assistant",
    text: "Done: the parser is split.",
    streaming: false,
    turnId: "turn-1",
  } as unknown as ChatMessage;

  function undoButtons(tree: ReactElement): ReactElement[] {
    return findPressables(tree).filter(
      (pressable) => pressableLabel(pressable) === UNDO_FILE_CHANGES_COPY.action,
    );
  }

  it("shows the button under a reply the screen marked undoable, without a fork button", () => {
    const onUndoFileChanges = vi.fn();
    const tree = ThreadMessage({ environmentId, threadId, message: reply, onUndoFileChanges });
    const buttons = undoButtons(tree);
    expect(buttons).toHaveLength(1);
    expect(
      findPressables(tree).filter(
        (pressable) => pressableLabel(pressable) === THREAD_FORK_COPY.action,
      ),
    ).toHaveLength(0);
    (buttons[0]!.props as { onPress: () => void }).onPress();
    expect(onUndoFileChanges).toHaveBeenCalledTimes(1);
  });

  it("shows nothing otherwise, and never under a sent message", () => {
    expect(undoButtons(ThreadMessage({ environmentId, threadId, message: reply }))).toHaveLength(0);
    expect(
      undoButtons(
        ThreadMessage({
          environmentId,
          threadId,
          message: { ...reply, role: "user", createdAt: "2026-10-22T10:00:00.000Z" } as ChatMessage,
          onUndoFileChanges: vi.fn(),
        }),
      ),
    ).toHaveLength(0);
  });
});

describe("ThreadMessage previews of very long messages", () => {
  const previewMessage = (role: "user" | "assistant") =>
    ({
      id: "m-long",
      role,
      text: "the head",
      textPreview: { fullLength: 48_000 },
      createdAt: "2026-11-10T10:00:00.000Z",
      streaming: false,
    }) as unknown as ChatMessage;

  it("shows the head with the whole-message control, and copies the whole text", async () => {
    const message = previewMessage("user");
    const tree = ThreadMessage({ environmentId, threadId, message });
    const controls = collectElements(
      tree,
      (element) => element.type === "MessageTextPreviewControl",
    );
    expect(controls).toHaveLength(1);
    expect(controls[0]!.props).toMatchObject({
      environmentId,
      threadId,
      message,
      fullLength: 48_000,
    });
    const copy = collectElements(tree, (element) => element.type === "CopyTextButton");
    expect(copy).toHaveLength(1);
    const readText = (copy[0]!.props as { readText?: () => Promise<string> }).readText;
    await expect(readText?.()).resolves.toBe("the whole text");
    expect(hoisted.readWholeMessageText).toHaveBeenCalledWith({ environmentId, threadId, message });
  });

  it("shows no control under a whole message and copies its text as is", () => {
    const tree = renderMessage([], { text: "short" });
    expect(
      collectElements(tree, (element) => element.type === "MessageTextPreviewControl"),
    ).toHaveLength(0);
    const copy = collectElements(tree, (element) => element.type === "CopyTextButton");
    expect(copy[0]?.props).toMatchObject({ text: "short", readText: undefined });
  });
});

describe("ThreadMessage read aloud", () => {
  const controls = (tree: ReactElement) =>
    collectElements(tree, (element) => element.type === "ReadAloudControls");

  it("offers a settled reply to read aloud, keyed by its thread and message", () => {
    hoisted.readAloudSupported = true;
    const found = controls(renderMessage([], { role: "assistant", text: "Done." }));
    expect(found).toHaveLength(1);
    expect(found[0]!.props).toMatchObject({
      readAloudKey: "env-1:thread-1\nm-1",
      markdown: "Done.",
      readText: undefined,
    });
  });

  it("reads the whole reply when the message holds only its head", async () => {
    hoisted.readAloudSupported = true;
    const found = controls(
      renderMessage([], {
        role: "assistant",
        text: "the head",
        textPreview: { fullLength: 48_000 },
      }),
    );
    const readText = (found[0]!.props as { readText?: () => Promise<string> }).readText;
    await expect(readText?.()).resolves.toBe("the whole text");
  });

  it("offers nothing while a reply streams, on an empty reply, on a sent message or without the module", () => {
    hoisted.readAloudSupported = true;
    expect(
      controls(renderMessage([], { role: "assistant", text: "Do", streaming: true })),
    ).toHaveLength(0);
    expect(controls(renderMessage([], { role: "assistant", text: "  " }))).toHaveLength(0);
    expect(controls(renderMessage([], { role: "user", text: "Read me" }))).toHaveLength(0);
    hoisted.readAloudSupported = false;
    expect(controls(renderMessage([], { role: "assistant", text: "Done." }))).toHaveLength(0);
  });
});
