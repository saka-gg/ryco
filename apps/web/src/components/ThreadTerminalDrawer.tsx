import { usePaneEffect } from "./chat/PaneFocus";
import "@xterm/xterm/css/xterm.css";
import {
  createTerminalEventReconciler,
  createTerminalInputCoalescer,
  createTerminalReplayGate,
  isTerminalReplayEvent,
  isTerminalSnapshotDeltaFor,
  bracketedTerminalSnippet,
  selectPendingTerminalEventEntries,
  selectTerminalEventEntriesAfterSnapshot,
  terminalEventNeedsHydration,
  type TerminalReplayGate,
  agentTerminalLabel,
  keepsTerminalAfterExit,
} from "@ryco/client-runtime/state/terminal";
import { terminalSnippetBroker } from "../terminalSnippetInsertion";

import { FitAddon } from "@xterm/addon-fit";
import {
  ChevronDownIcon,
  Plus,
  SquareSplitHorizontal,
  TerminalSquare,
  Trash2,
  XIcon,
} from "lucide-react";
import {
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
  type TerminalEvent,
  type TerminalSessionSnapshot,
  type TerminalShells,
  type ThreadId,
} from "@ryco/contracts";
import { Terminal, type ITheme } from "@xterm/xterm";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { type TerminalContextSelection } from "~/lib/terminalContext";
import { openPathInEditor } from "../editorPreferences";
import {
  followAppTerminalAppearance,
  readTerminalFontFamily,
  terminalFollowsWindowGlass,
  terminalThemeFromApp,
} from "./terminal/terminalTheme";
import {
  collectWrappedTerminalLinkLine,
  extractTerminalLinks,
  isTerminalLinkActivation,
  resolvePathLinkTarget,
  resolveWrappedTerminalLinkRange,
  wrappedTerminalLinkRangeIntersectsBufferLine,
} from "../terminal-links";
import {
  isDiffToggleShortcut,
  isTerminalClearShortcut,
  isTerminalCloseShortcut,
  isTerminalNewShortcut,
  isTerminalSplitShortcut,
  isTerminalToggleShortcut,
  terminalDeleteShortcutData,
  terminalNavigationShortcutData,
} from "../keybindings";
import {
  DEFAULT_THREAD_TERMINAL_HEIGHT,
  DEFAULT_THREAD_TERMINAL_ID,
  MAX_TERMINALS_PER_GROUP,
  type ThreadTerminalGroup,
} from "../types";
import { readEnvironmentApi } from "~/environmentApi";
import { useLongPress } from "~/hooks/useLongPress";
import { usePresentationTier } from "~/hooks/usePresentationTier";
import { readLocalApi } from "~/localApi";
import {
  approximateTextBytes,
  isWebPerfProfileEnabled,
  readWebPerfNow,
  recordWebPerf,
} from "~/perf/perfInstrumentation";
import {
  selectTerminalEventEntries,
  selectThreadTerminalState,
  useTerminalStateStore,
} from "../terminalStateStore";
import {
  rememberTerminalDimensions,
  returnPreparedTerminalOpen,
  takePreparedTerminalOpen,
  terminalLaunchKey,
  type TerminalDimensions,
  type TerminalSurfaceLayout,
} from "../terminalPrepare";
import {
  createTerminalViewCache,
  isTerminalEventIdSpaceReset,
  isTerminalViewCurrent,
  resolveTerminalViewCatchUp,
  terminalViewCacheKey,
} from "./terminalViewCache";
import { errorMessage } from "~/lib/errorMessage";
import { registerIdleMemoryTrim } from "~/lib/idleMemoryTrim";

const MIN_DRAWER_HEIGHT = 180;
const MAX_DRAWER_HEIGHT_RATIO = 0.75;
const MULTI_CLICK_SELECTION_ACTION_DELAY_MS = 260;

function maxDrawerHeight(): number {
  if (typeof window === "undefined") return DEFAULT_THREAD_TERMINAL_HEIGHT;
  return Math.max(MIN_DRAWER_HEIGHT, Math.floor(window.innerHeight * MAX_DRAWER_HEIGHT_RATIO));
}

function clampDrawerHeight(height: number): number {
  const safeHeight = Number.isFinite(height) ? height : DEFAULT_THREAD_TERMINAL_HEIGHT;
  const maxHeight = maxDrawerHeight();
  return Math.min(Math.max(Math.round(safeHeight), MIN_DRAWER_HEIGHT), maxHeight);
}

function writeSystemMessage(terminal: Terminal, message: string): void {
  terminal.write(`\r\n[terminal] ${message}\r\n`);
}

export function writeTerminalSnapshot(terminal: Terminal, snapshot: TerminalSessionSnapshot): void {
  terminal.write("\u001bc");
  if (snapshot.history.length > 0) {
    terminal.write(snapshot.history);
  }
}

interface CachedTerminalViewState {
  readonly fitAddon: FitAddon;
  readonly eventReconciler: ReturnType<typeof createTerminalEventReconciler>;
  readonly replayGate: TerminalReplayGate;
  readonly hydratedSnapshot: TerminalSessionSnapshot | null;
}

const terminalViewCache = createTerminalViewCache<Terminal, CachedTerminalViewState>();
/**
 * Drawers an idle trim unmounts (`hidden-terminal-drawers`) stash their views
 * once React commits that, after this trim ran: the views they stash then go too.
 */
const TERMINAL_VIEW_TRIM_SETTLE_MS = 1_000;
registerIdleMemoryTrim("terminal-views", () => {
  terminalViewCache.clear();
  setTimeout(() => terminalViewCache.clear(), TERMINAL_VIEW_TRIM_SETTLE_MS);
});

let terminalStoreResetWatchInstalled = false;
/**
 * A reset of the terminal store (hosted account teardown) restarts its event
 * ids and drops the session the kept views belong to: their output must not
 * reappear, and their applied event ids no longer order new events.
 */
function watchTerminalStoreResets(): void {
  if (terminalStoreResetWatchInstalled) return;
  terminalStoreResetWatchInstalled = true;
  useTerminalStateStore.subscribe((state, previousState) => {
    if (isTerminalEventIdSpaceReset(previousState.nextTerminalEventId, state.nextTerminalEventId)) {
      terminalViewCache.clear();
    }
  });
}

export function disposeCachedTerminalViewsForTests(): void {
  terminalViewCache.clear();
}

function sameTerminalDimensions(
  left: TerminalDimensions | null,
  right: TerminalDimensions | null,
): boolean {
  return left !== null && right !== null && left.cols === right.cols && left.rows === right.rows;
}

interface TerminalOutputBatcher {
  writeOutput: (data: string) => void;
  flush: () => void;
  dispose: () => void;
}

function requestTerminalOutputFlush(callback: () => void): () => void {
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    const frame = window.requestAnimationFrame(callback);
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }

  const timer = setTimeout(callback, 0);
  return () => {
    clearTimeout(timer);
  };
}

export function createTerminalOutputBatcher(options: {
  write: (data: string) => void;
  requestFlush?: (callback: () => void) => () => void;
}): TerminalOutputBatcher {
  const requestFlush = options.requestFlush ?? requestTerminalOutputFlush;
  let pendingOutput = "";
  let cancelScheduledFlush: (() => void) | null = null;

  const flush = () => {
    if (cancelScheduledFlush !== null) {
      cancelScheduledFlush();
      cancelScheduledFlush = null;
    }

    if (pendingOutput.length === 0) {
      return;
    }

    const output = pendingOutput;
    pendingOutput = "";
    options.write(output);
  };

  const runScheduledFlush = () => {
    cancelScheduledFlush = null;
    flush();
  };

  const scheduleFlush = () => {
    if (cancelScheduledFlush !== null) {
      return;
    }
    cancelScheduledFlush = requestFlush(runScheduledFlush);
  };

  return {
    writeOutput: (data) => {
      if (data.length === 0) {
        return;
      }
      pendingOutput += data;
      scheduleFlush();
    },
    flush,
    dispose: flush,
  };
}

export function resolveTabLabel(
  group: ThreadTerminalGroup,
  groupIndex: number,
  shellLabel?: string | null,
): string {
  if (group.terminalIds.length > 1) return `Split ${groupIndex}`;
  const agentLabel = agentTerminalLabel(group.terminalIds[0] ?? "");
  if (agentLabel) return agentLabel;
  return shellLabel ? `Terminal ${groupIndex} · ${shellLabel}` : `Terminal ${groupIndex}`;
}

/** The picker's name of a terminal's shell; null for the default shell and unknown ones. */
export function terminalShellLabel(
  shells: TerminalShells | null | undefined,
  shell: string | null | undefined,
): string | null {
  if (!shells || !shell || shell === shells.defaultId) return null;
  return shells.profiles.find((profile) => profile.id === shell)?.label ?? null;
}

export function groupHasRunningTerminal(
  group: ThreadTerminalGroup,
  runningTerminalIds: readonly string[],
): boolean {
  if (runningTerminalIds.length === 0) return false;
  const runningSet = new Set(runningTerminalIds);
  return group.terminalIds.some((id) => runningSet.has(id));
}

/** The drawer's terminals take the drawer's colors. */
function drawerTerminalTheme(mountElement?: HTMLElement | null): ITheme {
  return terminalThemeFromApp(
    mountElement?.closest(".thread-terminal-drawer") ??
      document.querySelector(".thread-terminal-drawer") ??
      document.body,
  );
}

function getTerminalSelectionRect(mountElement: HTMLElement): DOMRect | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const commonAncestor = range.commonAncestorContainer;
  const selectionRoot =
    commonAncestor instanceof Element ? commonAncestor : commonAncestor.parentElement;
  if (!(selectionRoot instanceof Element) || !mountElement.contains(selectionRoot)) {
    return null;
  }

  const rects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0 || rect.height > 0,
  );
  if (rects.length > 0) {
    return rects[rects.length - 1] ?? null;
  }

  const boundingRect = range.getBoundingClientRect();
  return boundingRect.width > 0 || boundingRect.height > 0 ? boundingRect : null;
}

export function resolveTerminalSelectionActionPosition(options: {
  bounds: { left: number; top: number; width: number; height: number };
  selectionRect: { right: number; bottom: number } | null;
  pointer: { x: number; y: number } | null;
  viewport?: { width: number; height: number } | null;
}): { x: number; y: number } {
  const { bounds, selectionRect, pointer, viewport } = options;
  const viewportWidth =
    viewport?.width ??
    (typeof window === "undefined" ? bounds.left + bounds.width + 8 : window.innerWidth);
  const viewportHeight =
    viewport?.height ??
    (typeof window === "undefined" ? bounds.top + bounds.height + 8 : window.innerHeight);
  const drawerLeft = Math.round(bounds.left);
  const drawerTop = Math.round(bounds.top);
  const drawerRight = Math.round(bounds.left + bounds.width);
  const drawerBottom = Math.round(bounds.top + bounds.height);
  const preferredX =
    selectionRect !== null
      ? Math.round(selectionRect.right)
      : pointer === null
        ? Math.round(bounds.left + bounds.width - 140)
        : Math.max(drawerLeft, Math.min(Math.round(pointer.x), drawerRight));
  const preferredY =
    selectionRect !== null
      ? Math.round(selectionRect.bottom + 4)
      : pointer === null
        ? Math.round(bounds.top + 12)
        : Math.max(drawerTop, Math.min(Math.round(pointer.y), drawerBottom));
  return {
    x: Math.max(8, Math.min(preferredX, Math.max(viewportWidth - 8, 8))),
    y: Math.max(8, Math.min(preferredY, Math.max(viewportHeight - 8, 8))),
  };
}

export function terminalSelectionActionDelayForClickCount(clickCount: number): number {
  return clickCount >= 2 ? MULTI_CLICK_SELECTION_ACTION_DELAY_MS : 0;
}

export function shouldHandleTerminalSelectionMouseUp(
  selectionGestureActive: boolean,
  button: number,
): boolean {
  return selectionGestureActive && button === 0;
}

interface TerminalViewportProps {
  threadRef: ScopedThreadRef;
  threadId: ThreadId;
  terminalId: string;
  terminalLabel: string;
  cwd: string;
  worktreePath?: string | null;
  runtimeEnv?: Record<string, string>;
  /** The shell profile to start in (`ServerConfig.terminalShells`); null for the default. */
  shell?: string | null;
  onSessionExited: () => void;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
  focusRequestId: number;
  autoFocus: boolean;
  resizeEpoch: number;
  drawerHeight: number;
  keybindings: ResolvedKeybindingsConfig;
  /** Which surface hosts the viewport; its last fitted size seeds early opens. */
  layout?: TerminalSurfaceLayout;
}

export function TerminalViewport({
  threadRef,
  threadId,
  terminalId,
  terminalLabel,
  cwd,
  worktreePath,
  runtimeEnv,
  shell = null,
  onSessionExited,
  onAddTerminalContext,
  focusRequestId,
  autoFocus,
  resizeEpoch,
  drawerHeight,
  keybindings,
  layout = "drawer",
}: TerminalViewportProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const environmentId = threadRef.environmentId;
  const hasHandledExitRef = useRef(false);
  const selectionPointerRef = useRef<{ x: number; y: number } | null>(null);
  const selectionGestureActiveRef = useRef(false);
  const selectionActionRequestIdRef = useRef(0);
  const selectionActionOpenRef = useRef(false);
  const selectionActionTimerRef = useRef<number | null>(null);
  const keybindingsRef = useRef(keybindings);
  const lastAppliedTerminalEventIdRef = useRef(0);
  const terminalHydratedRef = useRef(false);
  /** Size the server last heard (open or resize); avoids redundant resize RPCs. */
  const lastSentDimensionsRef = useRef<TerminalDimensions | null>(null);
  const handleSessionExited = useEffectEvent(() => {
    onSessionExited();
  });
  const handleAddTerminalContext = useEffectEvent((selection: TerminalContextSelection) => {
    onAddTerminalContext(selection);
  });
  const readTerminalLabel = useEffectEvent(() => terminalLabel);

  useEffect(() => {
    keybindingsRef.current = keybindings;
  }, [keybindings]);

  usePaneEffect(() => {
    const mount = containerRef.current;
    if (!mount) return;

    let disposed = false;
    const api = readEnvironmentApi(environmentId);
    const localApi = readLocalApi();
    if (!api || !localApi) return;
    const snippetRequest = terminalSnippetBroker.read({ threadRef, terminalId });
    // Held while this pane shows the terminal: a node that scopes output sends it only then, and
    // every open below attaches it before taking its snapshot.
    const releaseOutput = api.terminal.attachOutput?.({ threadId, terminalId }) ?? null;
    const viewKey = terminalViewCacheKey(environmentId, threadId, terminalId);
    const launchKey = terminalLaunchKey({ cwd, worktreePath, runtimeEnv, shell });
    // A snippet insertion tracks parse progress from a fresh hydration.
    if (snippetRequest) terminalViewCache.discard(viewKey);
    const cachedView = snippetRequest ? null : terminalViewCache.take(viewKey, launchKey);
    const eventReconciler = cachedView?.state.eventReconciler ?? createTerminalEventReconciler();
    let hydratedSnapshot: TerminalSessionSnapshot | null =
      cachedView?.state.hydratedSnapshot ?? null;
    let appliedCursor: TerminalSessionSnapshot["cursor"] = cachedView?.appliedCursor;
    let parsedCursor: TerminalSessionSnapshot["cursor"];
    const inputBlocked = () =>
      terminalSnippetBroker.inputBlocked({ threadRef, terminalId }, hydratedSnapshot?.inputEpoch);

    let fitAddon: FitAddon;
    let terminal: Terminal;
    if (cachedView) {
      // Reattach the kept view: its buffer, scroll position and parsed state
      // survive, so it shows content immediately.
      fitAddon = cachedView.state.fitAddon;
      terminal = cachedView.terminal;
      mount.append(cachedView.element);
      // Appearance may have changed while it was detached.
      terminal.options.theme = drawerTerminalTheme(mount);
      const fontFamily = readTerminalFontFamily();
      if (terminal.options.fontFamily !== fontFamily) terminal.options.fontFamily = fontFamily;
      fitAddon.fit();
      terminal.refresh(0, terminal.rows - 1);
    } else {
      fitAddon = new FitAddon();
      terminal = new Terminal({
        cursorBlink: true,
        allowProposedApi: true,
        lineHeight: 1.2,
        fontSize: 12,
        scrollback: 5_000,
        fontFamily: readTerminalFontFamily(),
        allowTransparency: terminalFollowsWindowGlass(),
        theme: drawerTerminalTheme(mount),
      });
      terminal.loadAddon(fitAddon);
      terminal.open(mount);
      fitAddon.fit();
    }

    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    const replayGate = cachedView?.state.replayGate ?? createTerminalReplayGate(terminal);
    const outputBatcher = createTerminalOutputBatcher({
      write: (data) => {
        terminal.write(data);
      },
    });
    const writeBufferedSystemMessage = (targetTerminal: Terminal, message: string) => {
      outputBatcher.flush();
      writeSystemMessage(targetTerminal, message);
    };

    const stopFollowingAppearance = followAppTerminalAppearance(terminal, {
      theme: () => drawerTerminalTheme(containerRef.current),
      refit: () => fitAddon.fit(),
    });

    const clearSelectionAction = () => {
      selectionActionRequestIdRef.current += 1;
      if (selectionActionTimerRef.current !== null) {
        window.clearTimeout(selectionActionTimerRef.current);
        selectionActionTimerRef.current = null;
      }
    };

    const readSelectionAction = (): {
      position: { x: number; y: number };
      selection: TerminalContextSelection;
    } | null => {
      const activeTerminal = terminalRef.current;
      const mountElement = containerRef.current;
      if (!activeTerminal || !mountElement || !activeTerminal.hasSelection()) {
        return null;
      }
      const selectionText = activeTerminal.getSelection();
      const selectionPosition = activeTerminal.getSelectionPosition();
      const normalizedText = selectionText.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
      if (!selectionPosition || normalizedText.length === 0) {
        return null;
      }
      const lineStart = selectionPosition.start.y + 1;
      const lineCount = normalizedText.split("\n").length;
      const lineEnd = Math.max(lineStart, lineStart + lineCount - 1);
      const bounds = mountElement.getBoundingClientRect();
      const selectionRect = getTerminalSelectionRect(mountElement);
      const position = resolveTerminalSelectionActionPosition({
        bounds,
        selectionRect:
          selectionRect === null
            ? null
            : { right: selectionRect.right, bottom: selectionRect.bottom },
        pointer: selectionPointerRef.current,
      });
      return {
        position,
        selection: {
          terminalId,
          terminalLabel: readTerminalLabel(),
          lineStart,
          lineEnd,
          text: normalizedText,
        },
      };
    };

    const showSelectionAction = async () => {
      if (selectionActionOpenRef.current) {
        return;
      }
      const nextAction = readSelectionAction();
      if (!nextAction) {
        clearSelectionAction();
        return;
      }
      const requestId = ++selectionActionRequestIdRef.current;
      selectionActionOpenRef.current = true;
      try {
        const clicked = await localApi.contextMenu.show(
          [{ id: "add-to-chat", label: "Add to chat" }],
          nextAction.position,
        );
        if (requestId !== selectionActionRequestIdRef.current || clicked !== "add-to-chat") {
          return;
        }
        handleAddTerminalContext(nextAction.selection);
        terminalRef.current?.clearSelection();
        terminalRef.current?.focus();
      } finally {
        selectionActionOpenRef.current = false;
      }
    };

    const sendTerminalInput = async (data: string, fallbackError: string) => {
      if (inputBlocked()) return;
      const activeTerminal = terminalRef.current;
      if (!activeTerminal) return;
      try {
        await api.terminal.write({ threadId, terminalId, data });
      } catch (error) {
        writeBufferedSystemMessage(activeTerminal, errorMessage(error, fallbackError));
      }
    };

    terminal.attachCustomKeyEventHandler((event) => {
      if (inputBlocked()) {
        event.preventDefault();
        return false;
      }
      const currentKeybindings = keybindingsRef.current;
      const options = { context: { terminalFocus: true, terminalOpen: true } };
      if (
        isTerminalToggleShortcut(event, currentKeybindings, options) ||
        isTerminalSplitShortcut(event, currentKeybindings, options) ||
        isTerminalNewShortcut(event, currentKeybindings, options) ||
        isTerminalCloseShortcut(event, currentKeybindings, options) ||
        isDiffToggleShortcut(event, currentKeybindings, options)
      ) {
        return false;
      }

      const navigationData = terminalNavigationShortcutData(event);
      if (navigationData !== null) {
        event.preventDefault();
        event.stopPropagation();
        void sendTerminalInput(navigationData, "Failed to move cursor");
        return false;
      }

      const deleteData = terminalDeleteShortcutData(event);
      if (deleteData !== null) {
        event.preventDefault();
        event.stopPropagation();
        void sendTerminalInput(deleteData, "Failed to delete terminal input");
        return false;
      }

      if (!isTerminalClearShortcut(event)) return true;
      event.preventDefault();
      event.stopPropagation();
      void sendTerminalInput("\u000c", "Failed to clear terminal");
      return false;
    });

    const terminalLinksDisposable = terminal.registerLinkProvider({
      provideLinks: (bufferLineNumber, callback) => {
        const activeTerminal = terminalRef.current;
        if (!activeTerminal) {
          callback(undefined);
          return;
        }

        const wrappedLine = collectWrappedTerminalLinkLine(bufferLineNumber, (bufferLineIndex) =>
          activeTerminal.buffer.active.getLine(bufferLineIndex),
        );
        if (!wrappedLine) {
          callback(undefined);
          return;
        }

        const links = extractTerminalLinks(wrappedLine.text)
          .map((match) => ({
            match,
            range: resolveWrappedTerminalLinkRange(wrappedLine, match),
          }))
          .filter(({ range }) =>
            wrappedTerminalLinkRangeIntersectsBufferLine(range, bufferLineNumber),
          );
        if (links.length === 0) {
          callback(undefined);
          return;
        }

        callback(
          links.map(({ match, range }) => ({
            text: match.text,
            range,
            activate: (event: MouseEvent) => {
              if (!isTerminalLinkActivation(event)) return;

              const latestTerminal = terminalRef.current;
              if (!latestTerminal) return;

              if (match.kind === "url") {
                void localApi.shell.openExternal(match.text).catch((error: unknown) => {
                  writeBufferedSystemMessage(
                    latestTerminal,
                    errorMessage(error, "Unable to open link"),
                  );
                });
                return;
              }

              const target = resolvePathLinkTarget(match.text, cwd);
              void openPathInEditor(environmentId, target).catch((error) => {
                writeBufferedSystemMessage(
                  latestTerminal,
                  errorMessage(error, "Unable to open path"),
                );
              });
            },
          })),
        );
      },
    });

    // Keys typed while a write is unanswered leave together with the next write.
    const input = createTerminalInputCoalescer({
      send: (data) => api.terminal.write({ threadId, terminalId, data }),
      onError: (err) =>
        writeBufferedSystemMessage(terminal, errorMessage(err, "Terminal write failed")),
    });
    const inputDisposable = terminal.onData((data) => {
      if (inputBlocked()) return;
      // Replayed output already had its queries answered (or timed out) when it was live.
      if (replayGate.dropsData(data)) return;
      input.push(data);
    });

    const selectionDisposable = terminal.onSelectionChange(() => {
      if (terminalRef.current?.hasSelection()) {
        return;
      }
      clearSelectionAction();
    });

    const handleMouseUp = (event: MouseEvent) => {
      const shouldHandle = shouldHandleTerminalSelectionMouseUp(
        selectionGestureActiveRef.current,
        event.button,
      );
      selectionGestureActiveRef.current = false;
      if (!shouldHandle) {
        return;
      }
      selectionPointerRef.current = { x: event.clientX, y: event.clientY };
      const delay = terminalSelectionActionDelayForClickCount(event.detail);
      selectionActionTimerRef.current = window.setTimeout(() => {
        selectionActionTimerRef.current = null;
        window.requestAnimationFrame(() => {
          void showSelectionAction();
        });
      }, delay);
    };
    const handlePointerDown = (event: PointerEvent) => {
      clearSelectionAction();
      selectionGestureActiveRef.current = event.button === 0;
    };
    window.addEventListener("mouseup", handleMouseUp);
    mount.addEventListener("pointerdown", handlePointerDown);

    const applyTerminalEvent = (event: TerminalEvent) => {
      const perfEnabled = isWebPerfProfileEnabled();
      const startedAt = perfEnabled ? readWebPerfNow() : 0;
      const recordTerminalApply = () => {
        if (!perfEnabled) {
          return;
        }
        recordWebPerf("web.terminal.drawer.events.apply", {
          ...(event.type === "output" ? { bytes: approximateTextBytes(event.data) } : {}),
          durationMs: readWebPerfNow() - startedAt,
        });
      };
      const activeTerminal = terminalRef.current;
      if (!activeTerminal) {
        recordTerminalApply();
        return;
      }

      if (event.type === "activity") {
        // Tracked so a reconnect replay can tell missed output from activity already seen.
        eventReconciler.accept(event);
        recordTerminalApply();
        return;
      }

      if (!eventReconciler.accept(event)) {
        recordTerminalApply();
        return;
      }

      // A replay (or a start that left its history out) carries no history: the view
      // still shows output up to the old cursor, which the re-hydrating open asks the
      // server to continue from.
      const needsHydration = terminalEventNeedsHydration(event);
      if (!needsHydration) {
        appliedCursor =
          event.type === "started" || event.type === "restarted"
            ? event.snapshot.cursor
            : (event.cursor ?? appliedCursor);
      }

      if (event.type === "output") {
        if (terminalSnippetBroker.read({ threadRef, terminalId })) {
          activeTerminal.write(event.data, () => {
            parsedCursor = event.cursor;
          });
        } else {
          outputBatcher.writeOutput(event.data);
        }
        clearSelectionAction();
        recordTerminalApply();
        return;
      }

      outputBatcher.flush();

      if (event.type === "started" || event.type === "restarted") {
        if (
          snippetRequest &&
          hydratedSnapshot?.inputEpoch &&
          event.snapshot.inputEpoch !== hydratedSnapshot.inputEpoch
        ) {
          snippetRequest.complete(
            new Error(
              "The terminal restarted during insertion. Nothing was sent; insert the snippet again.",
            ),
          );
        }
        hasHandledExitRef.current = false;
        clearSelectionAction();
        if (needsHydration) {
          // A start this view's own open already answered with its history.
          if (
            !isTerminalReplayEvent(event) &&
            isTerminalViewCurrent(event.snapshot.cursor, appliedCursor)
          ) {
            recordTerminalApply();
            return;
          }
          // Output was missed while disconnected, or the start of a terminal this
          // connection had not attached left its history out: re-hydrate from
          // terminal.open instead of resetting to an empty snapshot.
          terminalHydratedRef.current = false;
          void openTerminal({ resync: true });
          recordTerminalApply();
          return;
        }
        replayGate.replay(() => writeTerminalSnapshot(activeTerminal, event.snapshot));
        hydratedSnapshot = event.snapshot;
        if (snippetRequest)
          activeTerminal.write("", () => {
            parsedCursor = event.snapshot.cursor;
          });
        recordTerminalApply();
        return;
      }

      if (event.type === "cleared") {
        clearSelectionAction();
        activeTerminal.clear();
        activeTerminal.write("\u001bc");
        recordTerminalApply();
        return;
      }

      if (event.type === "error") {
        writeBufferedSystemMessage(activeTerminal, event.message);
        recordTerminalApply();
        return;
      }

      const details = [
        typeof event.exitCode === "number" ? `code ${event.exitCode}` : null,
        typeof event.exitSignal === "number" ? `signal ${event.exitSignal}` : null,
      ]
        .filter((value): value is string => value !== null)
        .join(", ");
      writeBufferedSystemMessage(
        activeTerminal,
        details.length > 0 ? `Process exited (${details})` : "Process exited",
      );
      if (hasHandledExitRef.current) {
        recordTerminalApply();
        return;
      }
      hasHandledExitRef.current = true;
      window.setTimeout(() => {
        if (!hasHandledExitRef.current) {
          return;
        }
        handleSessionExited();
      }, 0);
      recordTerminalApply();
    };
    const readTerminalEventEntries = () =>
      selectTerminalEventEntries(
        useTerminalStateStore.getState().terminalEventEntriesByKey,
        threadRef,
        terminalId,
      );
    const applyPendingTerminalEvents = (
      terminalEventEntries: ReadonlyArray<{ id: number; event: TerminalEvent }>,
    ) => {
      const pendingEntries = selectPendingTerminalEventEntries(
        terminalEventEntries,
        lastAppliedTerminalEventIdRef.current,
      );
      for (const entry of pendingEntries) {
        applyTerminalEvent(entry.event);
        // A reconnect replay handed the view to a re-hydrating open, which applies
        // the buffer after its answer; the view still stands before this entry.
        if (!terminalHydratedRef.current) return;
        lastAppliedTerminalEventIdRef.current = entry.id;
      }
    };

    const unsubscribeTerminalEvents = useTerminalStateStore.subscribe((state, previousState) => {
      if (!terminalHydratedRef.current) {
        return;
      }

      const previousLastEntryId =
        selectTerminalEventEntries(
          previousState.terminalEventEntriesByKey,
          threadRef,
          terminalId,
        ).at(-1)?.id ?? 0;
      const nextEntries = selectTerminalEventEntries(
        state.terminalEventEntriesByKey,
        threadRef,
        terminalId,
      );
      const nextLastEntryId = nextEntries.at(-1)?.id ?? 0;
      if (nextLastEntryId === previousLastEntryId) {
        return;
      }

      applyPendingTerminalEvents(nextEntries);
    });

    const sendResizeIfChanged = (target: Terminal) => {
      const next = { cols: target.cols, rows: target.rows };
      rememberTerminalDimensions(layout, next);
      if (sameTerminalDimensions(lastSentDimensionsRef.current, next)) return;
      lastSentDimensionsRef.current = next;
      void api.terminal.resize({ threadId, terminalId, ...next }).catch(() => undefined);
    };

    let openGeneration = 0;
    /** An open asked for the history after `appliedCursor`; the view holds still until it answers. */
    let awaitingHistoryDelta = false;
    /** A full open still in flight; handed to the next mount if this one ends before it answers. */
    let fullOpenInFlight: {
      readonly promise: Promise<TerminalSessionSnapshot>;
      readonly dimensions: TerminalDimensions;
      readonly createdAt: number;
    } | null = null;
    const openTerminal = async (options?: { readonly resync?: boolean }) => {
      const generation = ++openGeneration;
      try {
        const activeTerminal = terminalRef.current;
        const activeFitAddon = fitAddonRef.current;
        if (!activeTerminal || !activeFitAddon) return;
        activeFitAddon.fit();
        // An explicit open (drawer toggle, shortcut, terminal tab) may already
        // have started the PTY while this chunk loaded; take that response
        // instead of opening a second time.
        const prepared =
          snippetRequest || options?.resync
            ? null
            : takePreparedTerminalOpen({ environmentId, threadId, terminalId, launchKey });
        // A view that already shows output up to `appliedCursor` (a reattach or a
        // reconnect resync) asks only for the history after it. Live events wait
        // in the store meanwhile, so the answer appends exactly onto that output.
        const sinceCursor = prepared || snippetRequest ? undefined : appliedCursor;
        awaitingHistoryDelta = sinceCursor !== undefined;
        if (awaitingHistoryDelta) terminalHydratedRef.current = false;
        const openDimensions = prepared?.dimensions ?? {
          cols: activeTerminal.cols,
          rows: activeTerminal.rows,
        };
        lastSentDimensionsRef.current = openDimensions;
        const opening =
          prepared?.promise ??
          api.terminal.open({
            threadId,
            terminalId,
            cwd,
            ...(worktreePath !== undefined ? { worktreePath } : {}),
            ...openDimensions,
            ...(runtimeEnv ? { env: runtimeEnv } : {}),
            ...(shell ? { shell } : {}),
            ...(snippetRequest ? { requireCurrentWorkspace: true } : {}),
            ...(sinceCursor ? { sinceCursor } : {}),
          });
        fullOpenInFlight =
          sinceCursor === undefined && !snippetRequest
            ? {
                promise: opening,
                dimensions: openDimensions,
                createdAt: prepared?.createdAt ?? Date.now(),
              }
            : null;
        const snapshot = await opening;
        if (disposed || generation !== openGeneration) return;
        fullOpenInFlight = null;
        awaitingHistoryDelta = false;
        hydratedSnapshot = snapshot;
        const historyDelta = isTerminalSnapshotDeltaFor(snapshot, sinceCursor);
        const viewShowsOutput = terminalHydratedRef.current || sinceCursor !== undefined;
        terminalHydratedRef.current = true;
        if (
          !historyDelta &&
          viewShowsOutput &&
          isTerminalViewCurrent(snapshot.cursor, appliedCursor)
        ) {
          // The view already shows everything the answer holds (an older server
          // ignores `sinceCursor`): keep it and apply what arrived meanwhile.
          applyPendingTerminalEvents(readTerminalEventEntries());
          if (generation !== openGeneration) return;
        } else {
          eventReconciler.reset(snapshot);
          // Output batched before the answer belongs before what it writes.
          outputBatcher.flush();
          replayGate.replay(() => {
            if (historyDelta) {
              if (snapshot.history.length > 0) activeTerminal.write(snapshot.history);
            } else {
              writeTerminalSnapshot(activeTerminal, snapshot);
            }
          });
          appliedCursor = snapshot.cursor;
          if (snippetRequest)
            activeTerminal.write("", () => {
              parsedCursor = snapshot.cursor;
            });
          const bufferedEntries = readTerminalEventEntries();
          const replayEntries = selectTerminalEventEntriesAfterSnapshot(
            bufferedEntries,
            snapshot.updatedAt,
            snapshot.cursor,
          );
          for (const entry of replayEntries) {
            applyTerminalEvent(entry.event);
            // A reconnect replay among them started its own re-hydration.
            if (generation !== openGeneration) return;
          }
          lastAppliedTerminalEventIdRef.current = bufferedEntries.at(-1)?.id ?? 0;
        }
        // One resize at most: only when the fitted size differs from the size
        // the PTY was opened (or prepared) with.
        activeFitAddon.fit();
        sendResizeIfChanged(activeTerminal);
        if (!snippetRequest && inputBlocked())
          writeBufferedSystemMessage(
            activeTerminal,
            "Snippet delivery is unconfirmed. Input is blocked; close this pane and open a new terminal to continue.",
          );
        if (autoFocus && !options?.resync) {
          window.requestAnimationFrame(() => {
            activeTerminal.focus();
          });
        }
      } catch (err) {
        if (disposed || generation !== openGeneration) return;
        fullOpenInFlight = null;
        // A failed resync or delta open keeps applying live events over the
        // scrollback the view already shows, starting with those it held while
        // the open was in flight (an idle shell may send nothing to flush them).
        const resumeLiveEvents = options?.resync || awaitingHistoryDelta;
        awaitingHistoryDelta = false;
        if (resumeLiveEvents) {
          terminalHydratedRef.current = true;
          applyPendingTerminalEvents(readTerminalEventEntries());
        }
        snippetRequest?.complete(
          err instanceof Error ? err : new Error("Failed to open the thread terminal."),
        );
        writeBufferedSystemMessage(terminal, errorMessage(err, "Failed to open terminal"));
      }
    };

    // A reattached view first catches up from the client event buffer, so it
    // is current before the open round trip returns. This runs after openTerminal
    // exists: a buffered replay event re-hydrates through it.
    if (cachedView) {
      // A node that scopes output sent none for this terminal while its view was detached, so
      // the buffer cannot bring the view current; the delta open below does.
      const catchUp = api.terminal.isOutputScoped?.()
        ? null
        : resolveTerminalViewCatchUp(
            readTerminalEventEntries(),
            cachedView.lastAppliedTerminalEventId,
          );
      if (catchUp !== null) {
        // Output that arrived while the view was detached is not live either.
        replayGate.replay(() => {
          for (const entry of catchUp) {
            applyTerminalEvent(entry.event);
          }
          outputBatcher.flush();
        });
        lastAppliedTerminalEventIdRef.current =
          catchUp.at(-1)?.id ?? cachedView.lastAppliedTerminalEventId;
        terminalHydratedRef.current = true;
      }
    }

    // Layout can settle a moment after mount; refit then, and tell the
    // server only if the size actually changed after it was hydrated.
    const fitTimer = window.setTimeout(() => {
      const activeTerminal = terminalRef.current;
      const activeFitAddon = fitAddonRef.current;
      if (!activeTerminal || !activeFitAddon) return;
      const wasAtBottom =
        activeTerminal.buffer.active.viewportY >= activeTerminal.buffer.active.baseY;
      activeFitAddon.fit();
      if (wasAtBottom) {
        activeTerminal.scrollToBottom();
      }
      if (terminalHydratedRef.current) sendResizeIfChanged(activeTerminal);
    }, 30);
    void openTerminal();
    const snippetTimer = snippetRequest
      ? window.setInterval(() => {
          const request = terminalSnippetBroker.read({ threadRef, terminalId });
          if (!request) {
            if (snippetTimer !== null) window.clearInterval(snippetTimer);
            return;
          }
          if (
            disposed ||
            !request.isCurrent() ||
            request.target.cwd !== cwd ||
            request.target.worktreePath !== (worktreePath ?? null)
          ) {
            request.complete(
              new Error(
                "Insertion cancelled because the thread, connection, or workspace changed. Nothing was sent.",
              ),
            );
            return;
          }
          if (request.dispatched) return;
          const snapshot = hydratedSnapshot;
          if (!terminalHydratedRef.current || !snapshot) return;
          if (
            !snapshot.inputEpoch ||
            snapshot.status !== "running" ||
            snapshot.cwd !== cwd ||
            snapshot.worktreePath !== (worktreePath ?? null)
          ) {
            request.complete(
              new Error(
                "This terminal cannot guarantee insertion into the current session. Nothing was sent.",
              ),
            );
            return;
          }
          // The parser consumes output asynchronously. Wait for the shell's real
          // bracketed-paste advertisement; never force it on or fall back to raw paste.
          if (!terminal.modes.bracketedPasteMode || !parsedCursor) return;
          const inputEpoch = snapshot.inputEpoch;
          if (terminal.buffer.active.type === "alternate") {
            request.complete(
              new Error(
                "Insertion is unavailable while a full-screen terminal application is active. Nothing was sent.",
              ),
            );
            return;
          }
          const outputCursor = parsedCursor;
          request.dispatch(inputEpoch, (source) =>
            api.terminal.write({
              threadId,
              terminalId,
              data: bracketedTerminalSnippet(source),
              guard: { inputEpoch, outputCursor, cwd, worktreePath: worktreePath ?? null },
            }),
          );
        }, 25)
      : null;

    void snippetRequest?.promise.then(
      () => {
        if (!disposed && snippetRequest.isCurrent()) terminal.focus();
      },
      (error: Error) => {
        if (!disposed && snippetRequest.dispatched) {
          writeBufferedSystemMessage(terminal, error.message);
        }
      },
    );

    return () => {
      outputBatcher.dispose();
      disposed = true;
      if (snippetTimer !== null) window.clearInterval(snippetTimer);
      snippetRequest?.complete(
        new Error("Insertion cancelled because the terminal was closed or focus changed."),
      );
      const keptElement = terminal.element;
      // Keep a hydrated, still-open terminal's view for a quick reattach. A
      // closed or exited terminal, or one used for snippet delivery, is gone.
      // A view waiting for a delta still shows exactly the output up to its
      // applied cursor and event id, so it is kept as well.
      const keepView =
        keptElement !== undefined &&
        !snippetRequest &&
        (terminalHydratedRef.current || awaitingHistoryDelta) &&
        !hasHandledExitRef.current &&
        selectThreadTerminalState(
          useTerminalStateStore.getState().terminalStateByThreadKey,
          threadRef,
        ).terminalIds.includes(terminalId);
      const lastAppliedTerminalEventId = lastAppliedTerminalEventIdRef.current;
      terminalHydratedRef.current = false;
      lastAppliedTerminalEventIdRef.current = 0;
      lastSentDimensionsRef.current = null;
      unsubscribeTerminalEvents();
      // Unmounted before the full open answered: the next mount takes the same answer. Handed
      // back before this pane's hold goes, so the output stays held from the open's snapshot on.
      if (fullOpenInFlight && !keepView) {
        returnPreparedTerminalOpen({
          environmentId,
          threadId,
          terminalId,
          launchKey,
          ...fullOpenInFlight,
        });
      }
      releaseOutput?.();
      window.clearTimeout(fitTimer);
      inputDisposable.dispose();
      selectionDisposable.dispose();
      terminalLinksDisposable.dispose();
      if (selectionActionTimerRef.current !== null) {
        window.clearTimeout(selectionActionTimerRef.current);
      }
      window.removeEventListener("mouseup", handleMouseUp);
      mount.removeEventListener("pointerdown", handlePointerDown);
      stopFollowingAppearance();
      terminalRef.current = null;
      fitAddonRef.current = null;
      if (keepView) {
        watchTerminalStoreResets();
        terminalViewCache.stash(viewKey, {
          launchKey,
          terminal,
          element: keptElement,
          state: { fitAddon, eventReconciler, replayGate, hydratedSnapshot },
          lastAppliedTerminalEventId,
          appliedCursor,
        });
      } else {
        terminal.dispose();
      }
    };
    // autoFocus is intentionally omitted;
    // it is only read at mount time and must not trigger terminal teardown/recreation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, environmentId, runtimeEnv, shell, terminalId, threadId]);

  useEffect(() => {
    if (!autoFocus) return;
    const terminal = terminalRef.current;
    if (!terminal) return;
    const frame = window.requestAnimationFrame(() => {
      terminal.focus();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [autoFocus, focusRequestId]);

  useEffect(() => {
    const api = readEnvironmentApi(environmentId);
    const terminal = terminalRef.current;
    const fitAddon = fitAddonRef.current;
    if (!api || !terminal || !fitAddon) return;
    const wasAtBottom = terminal.buffer.active.viewportY >= terminal.buffer.active.baseY;
    const frame = window.requestAnimationFrame(() => {
      fitAddon.fit();
      if (wasAtBottom) {
        terminal.scrollToBottom();
      }
      const next = { cols: terminal.cols, rows: terminal.rows };
      rememberTerminalDimensions(layout, next);
      // Before hydration the open itself carries the size; afterwards only a
      // real change is worth a round trip.
      if (
        !terminalHydratedRef.current ||
        sameTerminalDimensions(lastSentDimensionsRef.current, next)
      ) {
        return;
      }
      lastSentDimensionsRef.current = next;
      void api.terminal.resize({ threadId, terminalId, ...next }).catch(() => undefined);
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [drawerHeight, environmentId, layout, resizeEpoch, terminalId, threadId]);
  return (
    <div
      ref={containerRef}
      className="app-content-surface relative h-full w-full overflow-hidden rounded-[4px] bg-background"
    />
  );
}

interface ThreadTerminalDrawerProps {
  threadRef: ScopedThreadRef;
  threadId: ThreadId;
  cwd: string;
  worktreePath?: string | null;
  runtimeEnv?: Record<string, string>;
  layout?: "drawer" | "panel";
  visible?: boolean;
  height: number;
  terminalIds: string[];
  runningTerminalIds: string[];
  /** Terminals an agent handed to the user that still wait for them: their tab shows a marker. */
  waitingTerminalIds?: ReadonlyArray<string>;
  activeTerminalId: string;
  terminalGroups: ThreadTerminalGroup[];
  activeTerminalGroupId: string;
  focusRequestId: number;
  /** Each terminal's shell profile, by terminal id; absent ones run the node's default. */
  terminalShells?: Record<string, string> | undefined;
  /** The node's shells; a menu offers them for a new terminal when there is a choice. */
  shells?: TerminalShells | null | undefined;
  onSplitTerminal: () => void;
  /** `shell`: a profile from `shells`; absent for the node's default shell. */
  onNewTerminal: (shell?: string) => void;
  splitShortcutLabel?: string | undefined;
  newShortcutLabel?: string | undefined;
  closeShortcutLabel?: string | undefined;
  onActiveTerminalChange: (terminalId: string) => void;
  onCloseTerminal: (terminalId: string) => void;
  onHeightChange: (height: number) => void;
  onAddTerminalContext: (selection: TerminalContextSelection) => void;
  keybindings: ResolvedKeybindingsConfig;
}

interface TerminalActionButtonProps {
  label: string;
  className: string;
  onClick: () => void;
  children: ReactNode;
}

/**
 * A terminal tab: select on tap, hover-revealed close on fine pointers. On
 * coarse pointers the close affordance stays visible, and on the phone tier
 * a long-press presents the close action through the shared action sheet.
 */
function TerminalTabItem(props: {
  group: { readonly id: string; readonly terminalIds: ReadonlyArray<string> };
  isActive: boolean;
  isRunning: boolean;
  /** A terminal of the tab waits for the user (an agent's hand-off). */
  isWaitingForUser: boolean;
  label: string;
  groupActiveTerminalId: string;
  canCloseTab: boolean;
  onActiveTerminalChange: (terminalId: string) => void;
  onCloseTerminal: (terminalId: string) => void;
}) {
  const {
    group,
    isActive,
    isRunning,
    isWaitingForUser,
    label,
    groupActiveTerminalId,
    canCloseTab,
    onActiveTerminalChange,
    onCloseTerminal,
  } = props;
  const closeTabLabel = `Close ${label}`;
  const closeTab = useCallback(() => {
    for (const terminalId of group.terminalIds) {
      onCloseTerminal(terminalId);
    }
  }, [group.terminalIds, onCloseTerminal]);
  const isPhoneTier = usePresentationTier() === "phone";
  const longPress = useLongPress(
    () => {
      if (!canCloseTab) return;
      const localApi = readLocalApi();
      if (!localApi) return;
      void localApi.contextMenu
        .show([{ id: "close-tab", label: closeTabLabel, destructive: true }] as const)
        .then((clicked) => {
          if (clicked === "close-tab") {
            closeTab();
          }
        });
    },
    { disabled: !isPhoneTier },
  );

  return (
    <div
      role="tab"
      aria-selected={isActive}
      data-terminal-tab-id={group.id}
      className={`group relative z-10 flex shrink-0 items-center gap-1.5 border-r border-border/70 px-2 text-xs transition-colors duration-150 ${
        isActive
          ? "text-foreground"
          : "text-muted-foreground hover:bg-accent/40 hover:text-foreground"
      }`}
      {...longPress}
    >
      <button
        type="button"
        className="flex min-w-0 items-center gap-1.5"
        onClick={() => onActiveTerminalChange(groupActiveTerminalId)}
      >
        <TerminalSquare className="size-3 shrink-0" />
        <span className="truncate">{label}</span>
        {isWaitingForUser ? (
          <span
            className="size-1.5 shrink-0 rounded-full bg-amber-500 ring-2 ring-amber-500/30"
            role="img"
            aria-label="Waiting for you"
            title="Waiting for you"
          />
        ) : (
          isRunning && (
            <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-label="Running" />
          )
        )}
      </button>
      {canCloseTab && (
        <Popover>
          <PopoverTrigger
            openOnHover
            render={
              <button
                type="button"
                className="inline-flex size-3.5 items-center justify-center rounded text-muted-foreground opacity-0 transition hover:bg-accent hover:text-foreground group-hover:opacity-100 pointer-coarse:relative pointer-coarse:opacity-100 pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:size-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2"
                onClick={(event) => {
                  event.stopPropagation();
                  closeTab();
                }}
                aria-label={closeTabLabel}
              />
            }
          >
            <XIcon className="size-2.5" />
          </PopoverTrigger>
          <PopoverPopup
            tooltipStyle
            side="bottom"
            sideOffset={6}
            align="center"
            className="pointer-events-none select-none"
          >
            {closeTabLabel}
          </PopoverPopup>
        </Popover>
      )}
    </div>
  );
}

function TerminalActionButton({ label, className, onClick, children }: TerminalActionButtonProps) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={<button type="button" className={className} onClick={onClick} aria-label={label} />}
      >
        {children}
      </PopoverTrigger>
      <PopoverPopup
        tooltipStyle
        side="bottom"
        sideOffset={6}
        align="center"
        className="pointer-events-none select-none"
      >
        {label}
      </PopoverPopup>
    </Popover>
  );
}

/** Opens a new terminal in one of the node's shells (PowerShell, Command Prompt, Git Bash…). */
function TerminalShellMenu(props: {
  readonly shells: TerminalShells;
  readonly onNewTerminal: (shell?: string) => void;
}) {
  const { shells } = props;
  return (
    <Menu>
      <MenuTrigger
        aria-label="New terminal in another shell"
        title="New terminal in another shell"
        className="inline-flex shrink-0 items-center border-r border-border/70 px-1 text-foreground/70 transition-colors hover:bg-accent/70 hover:text-foreground data-popup-open:bg-accent/70 phone:min-w-11 phone:justify-center"
      >
        <ChevronDownIcon className="size-3" />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuGroup>
          <MenuGroupLabel>New terminal</MenuGroupLabel>
          {shells.profiles.map((profile) => (
            <MenuItem
              key={profile.id}
              onClick={() =>
                profile.id === shells.defaultId
                  ? props.onNewTerminal()
                  : props.onNewTerminal(profile.id)
              }
            >
              <TerminalSquare className="size-3.5" />
              <span className="flex-1">{profile.label}</span>
              {profile.id === shells.defaultId ? (
                <span className="text-muted-foreground text-xs">Default</span>
              ) : null}
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

export default function ThreadTerminalDrawer({
  threadRef,
  threadId,
  cwd,
  worktreePath,
  runtimeEnv,
  layout = "drawer",
  visible = true,
  height,
  terminalIds,
  runningTerminalIds,
  waitingTerminalIds,
  activeTerminalId,
  terminalGroups,
  activeTerminalGroupId,
  focusRequestId,
  terminalShells,
  shells,
  onSplitTerminal,
  onNewTerminal,
  splitShortcutLabel,
  newShortcutLabel,
  closeShortcutLabel,
  onActiveTerminalChange,
  onCloseTerminal,
  onHeightChange,
  onAddTerminalContext,
  keybindings,
}: ThreadTerminalDrawerProps) {
  // A shell that ended has nothing more to show; an app's command has what it printed.
  const onExited = (terminalId: string) => {
    if (!keepsTerminalAfterExit(terminalId)) onCloseTerminal(terminalId);
  };
  const [drawerHeight, setDrawerHeight] = useState(() => clampDrawerHeight(height));
  const [resizeEpoch, setResizeEpoch] = useState(0);
  const [tabIndicatorStyle, setTabIndicatorStyle] = useState({ width: 0, x: 0, visible: false });
  const drawerHeightRef = useRef(drawerHeight);
  const terminalTablistRef = useRef<HTMLDivElement>(null);
  const lastSyncedHeightRef = useRef(clampDrawerHeight(height));
  const onHeightChangeRef = useRef(onHeightChange);
  const resizeStateRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
  } | null>(null);
  const didResizeDuringDragRef = useRef(false);

  const normalizedTerminalIds = useMemo(() => {
    const cleaned = [...new Set(terminalIds.map((id) => id.trim()).filter((id) => id.length > 0))];
    return cleaned.length > 0 ? cleaned : [DEFAULT_THREAD_TERMINAL_ID];
  }, [terminalIds]);

  const waitingSet = new Set(waitingTerminalIds ?? []);
  const normalizedRunningTerminalIds = useMemo(() => {
    if (runningTerminalIds.length === 0) return [];
    const validIdSet = new Set(normalizedTerminalIds);
    return runningTerminalIds.filter((id) => validIdSet.has(id));
  }, [normalizedTerminalIds, runningTerminalIds]);

  const resolvedActiveTerminalId = normalizedTerminalIds.includes(activeTerminalId)
    ? activeTerminalId
    : (normalizedTerminalIds[0] ?? DEFAULT_THREAD_TERMINAL_ID);

  const resolvedTerminalGroups = useMemo(() => {
    const validTerminalIdSet = new Set(normalizedTerminalIds);
    const assignedTerminalIds = new Set<string>();
    const usedGroupIds = new Set<string>();
    const nextGroups: ThreadTerminalGroup[] = [];

    const assignUniqueGroupId = (groupId: string): string => {
      if (!usedGroupIds.has(groupId)) {
        usedGroupIds.add(groupId);
        return groupId;
      }
      let suffix = 2;
      while (usedGroupIds.has(`${groupId}-${suffix}`)) {
        suffix += 1;
      }
      const uniqueGroupId = `${groupId}-${suffix}`;
      usedGroupIds.add(uniqueGroupId);
      return uniqueGroupId;
    };

    for (const terminalGroup of terminalGroups) {
      const nextTerminalIds = [
        ...new Set(terminalGroup.terminalIds.map((id) => id.trim()).filter((id) => id.length > 0)),
      ].filter((terminalId) => {
        if (!validTerminalIdSet.has(terminalId)) return false;
        if (assignedTerminalIds.has(terminalId)) return false;
        return true;
      });
      if (nextTerminalIds.length === 0) continue;

      for (const terminalId of nextTerminalIds) {
        assignedTerminalIds.add(terminalId);
      }

      const baseGroupId =
        terminalGroup.id.trim().length > 0
          ? terminalGroup.id.trim()
          : `group-${nextTerminalIds[0] ?? DEFAULT_THREAD_TERMINAL_ID}`;
      nextGroups.push({
        id: assignUniqueGroupId(baseGroupId),
        terminalIds: nextTerminalIds,
      });
    }

    for (const terminalId of normalizedTerminalIds) {
      if (assignedTerminalIds.has(terminalId)) continue;
      nextGroups.push({
        id: assignUniqueGroupId(`group-${terminalId}`),
        terminalIds: [terminalId],
      });
    }

    if (nextGroups.length > 0) {
      return nextGroups;
    }

    return [
      {
        id: `group-${resolvedActiveTerminalId}`,
        terminalIds: [resolvedActiveTerminalId],
      },
    ];
  }, [normalizedTerminalIds, resolvedActiveTerminalId, terminalGroups]);

  const resolvedActiveGroupIndex = useMemo(() => {
    const indexById = resolvedTerminalGroups.findIndex(
      (terminalGroup) => terminalGroup.id === activeTerminalGroupId,
    );
    if (indexById >= 0) return indexById;
    const indexByTerminal = resolvedTerminalGroups.findIndex((terminalGroup) =>
      terminalGroup.terminalIds.includes(resolvedActiveTerminalId),
    );
    return indexByTerminal >= 0 ? indexByTerminal : 0;
  }, [activeTerminalGroupId, resolvedActiveTerminalId, resolvedTerminalGroups]);

  const visibleTerminalIds = resolvedTerminalGroups[resolvedActiveGroupIndex]?.terminalIds ?? [
    resolvedActiveTerminalId,
  ];
  const isSplitView = visibleTerminalIds.length > 1;
  const hasReachedSplitLimit = visibleTerminalIds.length >= MAX_TERMINALS_PER_GROUP;
  const isPanelLayout = layout === "panel";
  const terminalLabelById = useMemo(
    () =>
      new Map(
        normalizedTerminalIds.map((terminalId, index) => [terminalId, `Terminal ${index + 1}`]),
      ),
    [normalizedTerminalIds],
  );
  const splitTerminalActionLabel = hasReachedSplitLimit
    ? `Split Terminal (max ${MAX_TERMINALS_PER_GROUP} per group)`
    : splitShortcutLabel
      ? `Split Terminal (${splitShortcutLabel})`
      : "Split Terminal";
  const newTerminalActionLabel = newShortcutLabel
    ? `New Terminal (${newShortcutLabel})`
    : "New Terminal";
  const closeTerminalActionLabel = closeShortcutLabel
    ? `Close Terminal (${closeShortcutLabel})`
    : "Close Terminal";
  const onSplitTerminalAction = useCallback(() => {
    if (hasReachedSplitLimit) return;
    onSplitTerminal();
  }, [hasReachedSplitLimit, onSplitTerminal]);
  const onNewTerminalAction = useCallback(() => {
    onNewTerminal();
  }, [onNewTerminal]);

  useEffect(() => {
    onHeightChangeRef.current = onHeightChange;
  }, [onHeightChange]);

  useEffect(() => {
    drawerHeightRef.current = drawerHeight;
  }, [drawerHeight]);

  const syncHeight = useCallback((nextHeight: number) => {
    const clampedHeight = clampDrawerHeight(nextHeight);
    if (lastSyncedHeightRef.current === clampedHeight) return;
    lastSyncedHeightRef.current = clampedHeight;
    onHeightChangeRef.current(clampedHeight);
  }, []);

  useEffect(() => {
    const clampedHeight = clampDrawerHeight(height);
    setDrawerHeight(clampedHeight);
    drawerHeightRef.current = clampedHeight;
    lastSyncedHeightRef.current = clampedHeight;
  }, [height, threadId]);

  const handleResizePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    didResizeDuringDragRef.current = false;
    resizeStateRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight: drawerHeightRef.current,
    };
  }, []);

  const handleResizePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const resizeState = resizeStateRef.current;
    if (!resizeState || resizeState.pointerId !== event.pointerId) return;
    event.preventDefault();
    const clampedHeight = clampDrawerHeight(
      resizeState.startHeight + (resizeState.startY - event.clientY),
    );
    if (clampedHeight === drawerHeightRef.current) {
      return;
    }
    didResizeDuringDragRef.current = true;
    drawerHeightRef.current = clampedHeight;
    setDrawerHeight(clampedHeight);
  }, []);

  const handleResizePointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const resizeState = resizeStateRef.current;
      if (!resizeState || resizeState.pointerId !== event.pointerId) return;
      resizeStateRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (!didResizeDuringDragRef.current) {
        return;
      }
      syncHeight(drawerHeightRef.current);
      setResizeEpoch((value) => value + 1);
    },
    [syncHeight],
  );

  useEffect(() => {
    if (!visible) {
      return;
    }

    const onWindowResize = () => {
      const clampedHeight = clampDrawerHeight(drawerHeightRef.current);
      const changed = clampedHeight !== drawerHeightRef.current;
      if (changed) {
        setDrawerHeight(clampedHeight);
        drawerHeightRef.current = clampedHeight;
      }
      if (!resizeStateRef.current) {
        syncHeight(clampedHeight);
      }
      setResizeEpoch((value) => value + 1);
    };
    window.addEventListener("resize", onWindowResize);
    return () => {
      window.removeEventListener("resize", onWindowResize);
    };
  }, [syncHeight, visible]);

  useEffect(() => {
    if (!visible) {
      return;
    }
    setResizeEpoch((value) => value + 1);
  }, [visible]);

  useLayoutEffect(() => {
    const tablist = terminalTablistRef.current;
    if (!tablist) {
      setTabIndicatorStyle((current) => ({ ...current, visible: false }));
      return;
    }
    const activeTab = tablist.querySelector<HTMLElement>(
      `[data-terminal-tab-id="${CSS.escape(resolvedTerminalGroups[resolvedActiveGroupIndex]?.id ?? "")}"]`,
    );
    if (!activeTab) {
      setTabIndicatorStyle((current) => ({ ...current, visible: false }));
      return;
    }
    setTabIndicatorStyle({
      width: activeTab.offsetWidth,
      x: activeTab.offsetLeft,
      visible: true,
    });
  }, [resolvedActiveGroupIndex, resolvedTerminalGroups, resizeEpoch]);

  useEffect(() => {
    return () => {
      syncHeight(drawerHeightRef.current);
    };
  }, [syncHeight]);

  return (
    <aside
      className={
        isPanelLayout
          ? "app-content-surface thread-terminal-drawer relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background"
          : "app-content-surface thread-terminal-drawer relative flex min-w-0 shrink-0 animate-[terminal-drawer-in_220ms_ease-out] flex-col overflow-hidden border-border/80 border-t bg-background"
      }
      style={isPanelLayout ? undefined : { height: `${drawerHeight}px` }}
    >
      {isPanelLayout ? null : (
        <div
          className="absolute inset-x-0 top-0 z-20 h-1.5 cursor-row-resize"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
        />
      )}

      <div
        role="tablist"
        aria-label="Terminals"
        // The phone tier grows the toolbar so its stretched action targets
        // clear the 44px touch floor (the strip's bottom border eats 1px);
        // combined with the work surface's keyboard-inset padding it stays
        // reachable above an open software keyboard.
        className="flex h-7 shrink-0 items-stretch border-border/70 border-b bg-muted/10 phone:h-12"
      >
        <div
          ref={terminalTablistRef}
          className="relative isolate flex min-w-0 flex-1 items-stretch overflow-x-auto"
        >
          <span
            className={`pointer-events-none absolute inset-y-0 left-0 z-0 bg-background transition-[transform,width,opacity] duration-[240ms] ease-out ${
              tabIndicatorStyle.visible ? "opacity-100" : "opacity-0"
            }`}
            style={{
              width: tabIndicatorStyle.width,
              transform: `translateX(${tabIndicatorStyle.x}px)`,
            }}
            aria-hidden
          />
          {resolvedTerminalGroups.map((group, groupIndex) => {
            const isActive = groupIndex === resolvedActiveGroupIndex;
            const isRunning = groupHasRunningTerminal(group, normalizedRunningTerminalIds);
            const label = resolveTabLabel(
              group,
              groupIndex + 1,
              terminalShellLabel(shells, terminalShells?.[group.terminalIds[0] ?? ""]),
            );
            const groupActiveTerminalId = group.terminalIds.includes(resolvedActiveTerminalId)
              ? resolvedActiveTerminalId
              : (group.terminalIds[0] ?? resolvedActiveTerminalId);
            const canCloseTab = resolvedTerminalGroups.length > 1;
            return (
              <TerminalTabItem
                key={group.id}
                group={group}
                isActive={isActive}
                isRunning={isRunning}
                isWaitingForUser={group.terminalIds.some((id) => waitingSet.has(id))}
                label={label}
                groupActiveTerminalId={groupActiveTerminalId}
                canCloseTab={canCloseTab}
                onActiveTerminalChange={onActiveTerminalChange}
                onCloseTerminal={onCloseTerminal}
              />
            );
          })}
          <TerminalActionButton
            className="inline-flex shrink-0 items-center border-r border-border/70 px-2 text-foreground/90 transition-colors hover:bg-accent/70 phone:min-w-11 phone:justify-center"
            onClick={onNewTerminalAction}
            label={newTerminalActionLabel}
          >
            <Plus className="size-3.25" />
          </TerminalActionButton>
          {shells && shells.profiles.length > 1 ? (
            <TerminalShellMenu shells={shells} onNewTerminal={onNewTerminal} />
          ) : null}
        </div>
        <div className="flex shrink-0 items-stretch border-l border-border/70">
          <TerminalActionButton
            className={`inline-flex items-center px-2 text-foreground/90 transition-colors phone:min-w-11 phone:justify-center ${
              hasReachedSplitLimit
                ? "cursor-not-allowed opacity-45 hover:bg-transparent"
                : "hover:bg-accent/70"
            }`}
            onClick={onSplitTerminalAction}
            label={splitTerminalActionLabel}
          >
            <SquareSplitHorizontal className="size-3.25" />
          </TerminalActionButton>
          <TerminalActionButton
            className="inline-flex items-center border-l border-border/70 px-2 text-foreground/90 transition-colors hover:bg-accent/70 phone:min-w-11 phone:justify-center"
            onClick={() => onCloseTerminal(resolvedActiveTerminalId)}
            label={closeTerminalActionLabel}
          >
            <Trash2 className="size-3.25" />
          </TerminalActionButton>
        </div>
      </div>

      <div className="min-h-0 w-full flex-1">
        {isSplitView ? (
          <div
            className="grid h-full w-full min-w-0 gap-0 overflow-hidden"
            style={{
              gridTemplateColumns: `repeat(${visibleTerminalIds.length}, minmax(0, 1fr))`,
            }}
          >
            {visibleTerminalIds.map((terminalId) => (
              <div
                key={terminalId}
                className={`min-h-0 min-w-0 border-l first:border-l-0 ${
                  terminalId === resolvedActiveTerminalId ? "border-border" : "border-border/70"
                }`}
                onMouseDown={() => {
                  if (terminalId !== resolvedActiveTerminalId) {
                    onActiveTerminalChange(terminalId);
                  }
                }}
              >
                <div className="h-full p-1">
                  <TerminalViewport
                    threadRef={threadRef}
                    threadId={threadId}
                    terminalId={terminalId}
                    terminalLabel={terminalLabelById.get(terminalId) ?? "Terminal"}
                    cwd={cwd}
                    {...(worktreePath !== undefined ? { worktreePath } : {})}
                    {...(runtimeEnv ? { runtimeEnv } : {})}
                    shell={terminalShells?.[terminalId] ?? null}
                    onSessionExited={() => onExited(terminalId)}
                    onAddTerminalContext={onAddTerminalContext}
                    focusRequestId={focusRequestId}
                    autoFocus={terminalId === resolvedActiveTerminalId}
                    resizeEpoch={resizeEpoch}
                    drawerHeight={drawerHeight}
                    keybindings={keybindings}
                    layout={layout}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="h-full p-1">
            <TerminalViewport
              key={resolvedActiveTerminalId}
              threadRef={threadRef}
              threadId={threadId}
              terminalId={resolvedActiveTerminalId}
              terminalLabel={terminalLabelById.get(resolvedActiveTerminalId) ?? "Terminal"}
              cwd={cwd}
              {...(worktreePath !== undefined ? { worktreePath } : {})}
              {...(runtimeEnv ? { runtimeEnv } : {})}
              shell={terminalShells?.[resolvedActiveTerminalId] ?? null}
              onSessionExited={() => onExited(resolvedActiveTerminalId)}
              onAddTerminalContext={onAddTerminalContext}
              focusRequestId={focusRequestId}
              autoFocus
              resizeEpoch={resizeEpoch}
              drawerHeight={drawerHeight}
              keybindings={keybindings}
              layout={layout}
            />
          </div>
        )}
      </div>
    </aside>
  );
}
