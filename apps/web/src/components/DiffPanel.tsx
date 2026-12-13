import { useLocalChanges } from "../rpc/useLocalChanges";
import { DiffStagingActions } from "./DiffStagingActions";
import type { GitLocalChangesScope } from "@ryco/contracts";
import {
  CHECKPOINT_BEFORE_MOVE_MESSAGE,
  isTurnDiffBeforeThreadMove,
  threadMoveCheckpointFloor,
} from "@ryco/shared/threadMove";
import { DiffLineBlame } from "./DiffLineBlame";
import { DiffComparisonControls } from "./DiffComparisonControls";
import { DiffImagePreview } from "./DiffImagePreview";
import { useComparison } from "../rpc/useComparison";
import type { DiffLineAnnotation, SelectedLineRange } from "@pierre/diffs";
import { FileDiff, type FileDiffMetadata, Virtualizer } from "@pierre/diffs/react";
import {
  formatFileReferenceTitle,
  normalizeFileReferencePath,
} from "@ryco/client-runtime/state/composer";
import {
  repositoryPathToWorkspacePath,
  workspacePathWithinRepository,
} from "@ryco/client-runtime/state/files";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { TurnId } from "@ryco/contracts";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  Columns2Icon,
  PilcrowIcon,
  Rows3Icon,
  TextWrapIcon,
} from "lucide-react";
import {
  buildReviewFileTree,
  type PullRequestFileStatus,
} from "@ryco/client-runtime/state/pull-request-review";
import {
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { openPathInEditorWithToast } from "../editorPreferences";
import { useGitStatus } from "~/lib/gitStatusState";
import { useCheckpointDiff } from "~/rpc/useProvider";
import { cn } from "~/lib/utils";
import { parseDiffRouteSearch, stripDiffSearchParams } from "../diffRouteSearch";
import { useDiffLayout } from "../hooks/useDiffLayout";
import { useTheme } from "../hooks/useTheme";
import {
  buildDiffParseCacheKey,
  DEFAULT_DIFF_PARSE_CACHE_MAX_ENTRIES,
  DiffParseCache,
  type DiffParseCacheKey,
  type DiffParseCacheSetOptions,
} from "../lib/diffParseCache";
import { getOffThreadDiffParser, OFF_THREAD_DIFF_PARSE_MIN_CHARS } from "../lib/diffParseOffThread";
import { ActiveDiffParser, type RenderablePatch } from "../lib/diffParsing";
import { registerIdleMemoryTrim } from "../lib/idleMemoryTrim";
import { useDiffFileNavigation } from "../hooks/useDiffFileNavigation";
import { useDiffHunkNavigation } from "../hooks/useDiffHunkNavigation";
import {
  areAllDiffFilesCollapsed,
  buildDiffHunkAnchors,
  diffPatchTotals,
  toggleAllDiffFiles,
} from "../lib/diffReviewNavigation";
import { DiffChangeMarkers } from "./DiffChangeMarkers";
import { DiffReviewToolbar } from "./DiffReviewToolbar";
import { FileTreePane, type FileTreeFiles } from "./pullRequests/files/FileTreePane";
import { fileStatusOf } from "./pullRequests/files/pullRequestFiles.logic";
import {
  DIFF_SURFACE_BASE_UNSAFE_CSS,
  GUTTER_UTILITY_UNSAFE_CSS,
  NEUTRAL_LINE_SELECTION_UNSAFE_CSS,
  PLAIN_ANNOTATION_UNSAFE_CSS,
  resolveDiffThemeName,
} from "../lib/diffRendering";
import { useTurnDiffSummaries } from "../hooks/useTurnDiffSummaries";
import { selectProjectByRef, useStore } from "../store";
import { createThreadStructureSelectorByRef } from "../storeSelectors";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../threadRoutes";
import { useSettings } from "../hooks/useSettings";
import { formatShortTimestamp } from "../timestampFormat";
import { usePerfMark } from "../perf/tabSwitchInstrumentation";
import { DiffPanelLoadingState, DiffPanelShell, type DiffPanelMode } from "./DiffPanelShell";
import { DiffWorkerPoolProvider } from "./DiffWorkerPoolProvider";
import {
  fileIndexedRenderKey,
  pendingDiffFileOf,
  shouldReadDiffFileByFile,
  useFileIndexedDiff,
} from "./diffPanel/fileIndexedDiff";
import { PendingDiffFile } from "./diffPanel/PendingDiffFile";
import {
  diffFileReference,
  diffLineSelection,
  fileLineSelectionRange,
  fileLineSelectionSide,
} from "./fileReferences/fileReferenceSelection";
import { FileReferenceNoteComposer } from "./fileReferences/FileReferenceNoteComposer";
import { useFileReferencePicker } from "./fileReferences/useFileReferencePicker";
import { ToggleGroup, Toggle } from "./ui/toggle-group";
import { type DiffSearchMatch, resolveDiffFilePath } from "../lib/diffSearch";
import { useDiffFindSurface } from "./diffSearch/diffFindSurface";
import { DiffSearchBar } from "./diffSearch/DiffSearchBar";
import {
  diffSearchHighlightCss,
  findRenderedDiffLineElement,
  hasRenderedDiffRows,
  waitForRenderedDiffRows,
} from "./diffSearch/diffSearchDom";
import { useDiffSearch } from "./diffSearch/useDiffSearch";
import { nextFrame, revealDiffLine } from "./pullRequests/files/diffReveal";
import { resolveDiffOpenInEditorTarget } from "./DiffPanel.openInEditor.logic";

type DiffThemeType = "light" | "dark";

// Open-in-editor affordances (clickable title, clickable line numbers). These
// fire local RPCs that cannot succeed from a phone, so the phone presentation
// omits them along with the click handlers.
const DIFF_PANEL_EDITOR_OPEN_UNSAFE_CSS = `
[data-title] {
  cursor: pointer;
  transition:
    color 120ms ease,
    text-decoration-color 120ms ease;
  text-decoration: underline;
  text-decoration-color: transparent;
  text-underline-offset: 2px;
}

[data-title]:hover {
  color: color-mix(in srgb, var(--foreground) 84%, var(--primary)) !important;
  text-decoration-color: currentColor;
}

[data-interactive-line-numbers] [data-line-number-content] {
  cursor: pointer;
}
`;

/** Find highlights: `ryco-diff-search-match` and `ryco-diff-search-current`. */
const DIFF_SEARCH_HIGHLIGHT_NAME = "ryco-diff-search";

// Desktop only: the gutter `+` that adds lines to the chat, its picked range
// and its note row.
const DIFF_PANEL_UNSAFE_CSS = `${DIFF_SURFACE_BASE_UNSAFE_CSS}${DIFF_PANEL_EDITOR_OPEN_UNSAFE_CSS}${diffSearchHighlightCss(DIFF_SEARCH_HIGHLIGHT_NAME)}${NEUTRAL_LINE_SELECTION_UNSAFE_CSS}${PLAIN_ANNOTATION_UNSAFE_CSS}${GUTTER_UTILITY_UNSAFE_CSS}`;
const NO_FILE_ANNOTATIONS: DiffLineAnnotation[] = [];
// The frozen phone tier keeps one match colour (no separate current match).
const DIFF_PANEL_PHONE_UNSAFE_CSS = `${DIFF_SURFACE_BASE_UNSAFE_CSS}${diffSearchHighlightCss(DIFF_SEARCH_HIGHLIGHT_NAME, { current: false })}`;

function resolveFileDiffPath(fileDiff: FileDiffMetadata): string {
  return resolveDiffFilePath(fileDiff);
}

function sortRenderableFiles(patch: RenderablePatch | null): FileDiffMetadata[] {
  if (!patch || patch.kind !== "files") {
    return [];
  }
  return patch.files.toSorted((left, right) =>
    resolveFileDiffPath(left).localeCompare(resolveFileDiffPath(right), undefined, {
      numeric: true,
      sensitivity: "base",
    }),
  );
}

interface ParsedDiffContent {
  readonly patch: RenderablePatch | null;
  readonly files: FileDiffMetadata[];
}

// Parsed-diff payloads are cached across turn/file switches so re-opening a
// previously viewed diff is instant, and rapid switching never re-parses (or
// re-queues worker highlight jobs for) identical content. Worker jobs for files
// that scroll out / unmount are cancelled by @pierre/diffs on unmount, so the
// queue does not stack as the selection changes.
// Weighed by patch length: a parsed payload holds at least its source text (context lines
// sit in both line arrays), so the budget bounds the parsed copies like the raw store's.
const RENDERABLE_PATCH_CACHE_MAX_CHARS = 16 * 1024 * 1024;
const renderablePatchCache = new DiffParseCache<ParsedDiffContent>(
  DEFAULT_DIFF_PARSE_CACHE_MAX_ENTRIES,
  RENDERABLE_PATCH_CACHE_MAX_CHARS,
);
// Parsed again from the raw patch on the next render that asks.
registerIdleMemoryTrim("diff-panel-parses", () => renderablePatchCache.clear());
const EMPTY_PARSED_DIFF_CONTENT: ParsedDiffContent = { patch: null, files: [] };
const DIFF_PANEL_PARSE_SCOPE = "diff-panel";

function buildFileDiffRenderKey(fileDiff: FileDiffMetadata): string {
  // A diff read file by file keeps one key per file, loaded or not (D6).
  return (
    fileIndexedRenderKey(fileDiff) ??
    fileDiff.cacheKey ??
    `${fileDiff.prevName ?? "none"}:${fileDiff.name}`
  );
}

function getDiffCollapseIconClassName(fileDiff: FileDiffMetadata): string {
  switch (fileDiff.type) {
    case "new":
      return "text-[var(--diffs-addition-base)]";
    case "deleted":
      return "text-[var(--diffs-deletion-base)]";
    case "change":
    case "rename-pure":
    case "rename-changed":
      return "text-[var(--diffs-modified-base)]";
    default:
      return "text-muted-foreground/80";
  }
}

interface DiffPanelProps {
  mode?: DiffPanelMode;
}

export { DiffWorkerPoolProvider } from "./DiffWorkerPoolProvider";

/** Leases the shared highlight pool only while the review surface is mounted. */
export default function DiffPanel(props: DiffPanelProps) {
  return (
    <DiffWorkerPoolProvider>
      <DiffPanelContent {...props} />
    </DiffWorkerPoolProvider>
  );
}

function DiffPanelContent({ mode = "inline" }: DiffPanelProps) {
  usePerfMark("DiffPanel");
  const navigate = useNavigate();
  const { resolvedTheme } = useTheme();
  const settings = useSettings();
  // Phone work surface: word wrap defaults on (320-430px columns are
  // unreadable with horizontal code scroll), open-in-editor taps are
  // suppressed, and the split-view toggle is hidden. The settings-driven
  // desktop defaults are untouched.
  const isPhonePresentation = mode === "phone";
  const [preferredDiffLayout, setDiffRenderMode] = useDiffLayout();
  const diffRenderMode = isPhonePresentation ? "stacked" : preferredDiffLayout;
  const [diffWordWrap, setDiffWordWrap] = useState(
    isPhonePresentation ? true : settings.diffWordWrap,
  );
  const [diffIgnoreWhitespace, setDiffIgnoreWhitespace] = useState(settings.diffIgnoreWhitespace);
  const [collapsedDiffFileKeys, setCollapsedDiffFileKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const patchViewportRef = useRef<HTMLDivElement>(null);
  const [fileTreeOpen, setFileTreeOpen] = useState(false);
  const fileTreeFilterRef = useRef<HTMLInputElement>(null);
  const [activeDiffParser] = useState(() => new ActiveDiffParser());
  const turnStripRef = useRef<HTMLDivElement>(null);
  const consumedFileJumpRef = useRef<string | null>(null);
  const previousDiffOpenRef = useRef(false);
  const [canScrollTurnStripLeft, setCanScrollTurnStripLeft] = useState(false);
  const [canScrollTurnStripRight, setCanScrollTurnStripRight] = useState(false);
  const routeThreadRef = useParams({
    strict: false,
    select: (params) => resolveThreadRouteRef(params),
  });
  const diffSearch = useSearch({
    strict: false,
    select: (search) => parseDiffRouteSearch(search),
  });
  const diffOpen = diffSearch.diff === "1";
  const activeThreadId = routeThreadRef?.threadId ?? null;
  const activeThread = useStore(
    useMemo(() => createThreadStructureSelectorByRef(routeThreadRef), [routeThreadRef]),
  );
  const activeProjectId = activeThread?.projectId ?? null;
  const activeProject = useStore((store) =>
    activeThread && activeProjectId
      ? selectProjectByRef(store, {
          environmentId: activeThread.environmentId,
          projectId: activeProjectId,
        })
      : undefined,
  );
  const activeCwd = activeThread?.worktreePath ?? activeProject?.cwd;
  // "Add to chat" from the gutter; the frozen phone tier does not get it.
  const fileReferencePicker = useFileReferencePicker(isPhonePresentation ? null : routeThreadRef);
  const gitStatusQuery = useGitStatus({
    environmentId: activeThread?.environmentId ?? null,
    cwd: activeCwd ?? null,
  });
  const isGitRepo = gitStatusQuery.data?.isRepo ?? true;
  const [localScope, setLocalScope] = useState<GitLocalChangesScope | null>(null);
  const [stagedCommitMessage, setStagedCommitMessage] = useState("");
  const reviewingLocal =
    localScope !== null && !isPhonePresentation && diffSearch.diffTurnId == null;
  const localChanges = useLocalChanges(
    activeThread?.environmentId ?? null,
    activeCwd ?? null,
    diffOpen && isGitRepo && reviewingLocal,
  );
  const comparison = useComparison({
    environmentId: activeThread?.environmentId ?? null,
    repositoryPath: activeProject?.cwd ?? null,
    cwd: activeCwd ?? null,
    ignoreWhitespace: diffIgnoreWhitespace,
    enabled:
      diffOpen &&
      isGitRepo &&
      !isPhonePresentation &&
      diffSearch.diffTurnId == null &&
      !reviewingLocal,
  });
  // Explicit checkpoint links continue to open the requested turn, even with a saved comparison.
  const comparing =
    !reviewingLocal &&
    !isPhonePresentation &&
    diffSearch.diffTurnId == null &&
    comparison.selection !== null;

  const { turnDiffSummaries, inferredCheckpointTurnCountByTurnId } =
    useTurnDiffSummaries(activeThread);
  const orderedTurnDiffSummaries = useMemo(
    () =>
      [...turnDiffSummaries].toSorted((left, right) => {
        const leftTurnCount =
          left.checkpointTurnCount ?? inferredCheckpointTurnCountByTurnId[left.turnId] ?? 0;
        const rightTurnCount =
          right.checkpointTurnCount ?? inferredCheckpointTurnCountByTurnId[right.turnId] ?? 0;
        if (leftTurnCount !== rightTurnCount) {
          return rightTurnCount - leftTurnCount;
        }
        return right.completedAt.localeCompare(left.completedAt);
      }),
    [inferredCheckpointTurnCountByTurnId, turnDiffSummaries],
  );

  const selectedTurnId = diffSearch.diffTurnId ?? null;
  const selectedFilePath = selectedTurnId !== null ? (diffSearch.diffFilePath ?? null) : null;
  const selectedTurn =
    selectedTurnId === null
      ? undefined
      : (orderedTurnDiffSummaries.find((summary) => summary.turnId === selectedTurnId) ??
        orderedTurnDiffSummaries[0]);
  const selectedCheckpointTurnCount =
    selectedTurn &&
    (selectedTurn.checkpointTurnCount ?? inferredCheckpointTurnCountByTurnId[selectedTurn.turnId]);
  // Checkpoints from before a project move live in the old checkout's repository: their turns
  // show no diff here, and the conversation diff starts at the move.
  const checkpointFloor = useMemo(
    () => threadMoveCheckpointFloor(activeThread?.activities ?? []),
    [activeThread?.activities],
  );
  const selectedTurnBeforeMove =
    typeof selectedCheckpointTurnCount === "number" &&
    isTurnDiffBeforeThreadMove(selectedCheckpointTurnCount, checkpointFloor);
  const selectedCheckpointRange = useMemo(
    () =>
      typeof selectedCheckpointTurnCount === "number" && !selectedTurnBeforeMove
        ? {
            fromTurnCount: Math.max(0, selectedCheckpointTurnCount - 1),
            toTurnCount: selectedCheckpointTurnCount,
          }
        : null,
    [selectedCheckpointTurnCount, selectedTurnBeforeMove],
  );
  const conversationCheckpointTurnCount = useMemo(() => {
    const turnCounts = orderedTurnDiffSummaries
      .map(
        (summary) =>
          summary.checkpointTurnCount ?? inferredCheckpointTurnCountByTurnId[summary.turnId],
      )
      .filter((value): value is number => typeof value === "number");
    if (turnCounts.length === 0) {
      return undefined;
    }
    const latest = Math.max(...turnCounts);
    return latest > 0 ? latest : undefined;
  }, [inferredCheckpointTurnCountByTurnId, orderedTurnDiffSummaries]);
  const conversationCheckpointRange = useMemo(
    () =>
      !selectedTurn &&
      typeof conversationCheckpointTurnCount === "number" &&
      conversationCheckpointTurnCount > (checkpointFloor ?? 0)
        ? {
            fromTurnCount: checkpointFloor ?? 0,
            toTurnCount: conversationCheckpointTurnCount,
          }
        : null,
    [checkpointFloor, conversationCheckpointTurnCount, selectedTurn],
  );
  const activeCheckpointRange = selectedTurn
    ? selectedCheckpointRange
    : conversationCheckpointRange;
  const conversationCacheScope = useMemo(() => {
    if (selectedTurn || orderedTurnDiffSummaries.length === 0) {
      return null;
    }
    return `conversation:${orderedTurnDiffSummaries.map((summary) => summary.turnId).join(",")}`;
  }, [orderedTurnDiffSummaries, selectedTurn]);
  // Large diffs (by the turns' own line counts) list their files first and load each
  // file's patch near the viewport (D6); smaller ones keep their one request.
  const readsDiffFileByFile = useMemo(
    () => shouldReadDiffFileByFile(selectedTurn ? [selectedTurn] : orderedTurnDiffSummaries),
    [orderedTurnDiffSummaries, selectedTurn],
  );
  const checkpointDiffInput = useMemo(
    () => ({
      environmentId: activeThread?.environmentId ?? null,
      threadId: activeThreadId,
      fromTurnCount: activeCheckpointRange?.fromTurnCount ?? null,
      toTurnCount: activeCheckpointRange?.toTurnCount ?? null,
      ignoreWhitespace: diffIgnoreWhitespace,
      cacheScope: selectedTurn ? `turn:${selectedTurn.turnId}` : conversationCacheScope,
      // Each completed turn yields a new conversation key; the superseded
      // full-range patch is dropped instead of being retained forever.
      cacheSlot: selectedTurn ? null : "conversation",
      fileIndex: readsDiffFileByFile,
      enabled: isGitRepo && !comparing && !reviewingLocal,
    }),
    [
      activeCheckpointRange?.fromTurnCount,
      activeCheckpointRange?.toTurnCount,
      activeThread?.environmentId,
      activeThreadId,
      comparing,
      conversationCacheScope,
      diffIgnoreWhitespace,
      isGitRepo,
      readsDiffFileByFile,
      reviewingLocal,
      selectedTurn,
    ],
  );
  const activeCheckpointDiffQuery = useCheckpointDiff(checkpointDiffInput);
  const fileIndexedDiff = useFileIndexedDiff(
    checkpointDiffInput,
    comparing || reviewingLocal ? null : activeCheckpointDiffQuery.data,
  );
  const selectedTurnCheckpointDiff = selectedTurn
    ? activeCheckpointDiffQuery.data?.diff
    : undefined;
  const conversationCheckpointDiff = selectedTurn
    ? undefined
    : activeCheckpointDiffQuery.data?.diff;
  const isLoadingCheckpointDiff = reviewingLocal
    ? localChanges.isLoading
    : comparing
      ? comparison.isLoading
      : activeCheckpointDiffQuery.isLoading;
  const checkpointDiffError = reviewingLocal
    ? localChanges.error
    : comparing
      ? comparison.error
      : activeCheckpointDiffQuery.error instanceof Error
        ? activeCheckpointDiffQuery.error.message
        : activeCheckpointDiffQuery.error
          ? "Failed to load checkpoint diff."
          : null;

  const selectedPatch =
    reviewingLocal && localScope
      ? localChanges.data?.[localScope].patch
      : comparing
        ? comparison.data?.patch
        : selectedTurn
          ? selectedTurnCheckpointDiff
          : conversationCheckpointDiff;
  const [blameSelection, setBlameSelection] = useState<{
    source: NonNullable<typeof comparison.data>["source"];
    file: FileDiffMetadata;
    side: "base" | "head";
    line: number;
  } | null>(null);
  // Reset selection with its source; a later reconnect must not resurrect an old dialog.
  if (blameSelection && (!comparing || blameSelection.source !== comparison.data?.source)) {
    setBlameSelection(null);
  }
  const comparisonRevision =
    reviewingLocal && localChanges.data
      ? JSON.stringify([activeThread?.environmentId, localScope, localChanges.data.revision])
      : comparison.data
        ? JSON.stringify([activeThread?.environmentId, comparison.data.source.revision])
        : null;
  // Local patches name repository-root paths; checkpoint and comparison images are read by blob ID.
  const imagePreviewCwd = reviewingLocal ? localChanges.data?.worktreePath : activeCwd;
  // The new side of these patches is a working file, not a stored blob.
  const comparingWorkingTree = comparing && comparison.data?.source.target === "workingTree";
  const afterIsWorkingTree = (reviewingLocal && localScope === "unstaged") || comparingWorkingTree;
  // Every review patch names repository-root paths, while the agent and the
  // Files panel work in the thread's folder, which can sit deeper in the
  // repository. When the two cannot be related, the folder is taken as the
  // root (a symlinked path, a repository without a remote).
  const diffRepositoryRoot = reviewingLocal
    ? (localChanges.data?.worktreePath ?? null)
    : comparing
      ? (comparison.data?.source.worktreePath ?? null)
      : (activeThread?.worktreePath ?? activeProject?.repositoryIdentity?.rootPath ?? null);
  const diffWorkspacePrefix =
    (activeCwd && diffRepositoryRoot
      ? workspacePathWithinRepository(activeCwd, diffRepositoryRoot)
      : null) ?? "";
  const hasResolvedPatch = typeof selectedPatch === "string";
  const hasNoNetChanges = hasResolvedPatch && selectedPatch.trim().length === 0;
  // The latest off-thread parse result, shown while it matches the pending parse.
  const [offThreadParsed, setOffThreadParsed] = useState<{
    readonly source: string;
    readonly key: string;
    readonly content: ParsedDiffContent;
  } | null>(null);
  const { content: parsedContent, pendingParse } = useMemo<{
    readonly content: ParsedDiffContent;
    readonly pendingParse: {
      readonly cacheKey: DiffParseCacheKey;
      readonly cacheOptions: DiffParseCacheSetOptions;
      readonly source: string;
    } | null;
  }>(() => {
    // Parsing does not depend on the theme: the worker pool drops its highlight
    // caches itself when the theme changes, so a theme toggle never re-parses.
    const parseScope = DIFF_PANEL_PARSE_SCOPE;
    // Read file by file: the files are parsed one by one as they arrive (D6).
    if (fileIndexedDiff && !comparing && !reviewingLocal) {
      return {
        content:
          fileIndexedDiff.files.length === 0
            ? EMPTY_PARSED_DIFF_CONTENT
            : {
                patch: { kind: "files", files: fileIndexedDiff.files },
                files: fileIndexedDiff.files,
              },
        pendingParse: null,
      };
    }
    const normalizedPatch = typeof selectedPatch === "string" ? selectedPatch : "";
    if (normalizedPatch.length === 0) {
      activeDiffParser.parse("", parseScope);
      return { content: EMPTY_PARSED_DIFF_CONTENT, pendingParse: null };
    }
    const turnScope =
      comparing || reviewingLocal
        ? `comparison:${comparisonRevision ?? "pending"}`
        : selectedTurn
          ? `turn:${selectedTurn.turnId}`
          : (conversationCacheScope ?? "conversation");
    const cacheKey = {
      turnId: turnScope,
      filePath: parseScope,
      // The local-changes and comparison revisions are server-side hashes over
      // their patches (the turn scope carries them), so they already identify
      // the content without hashing megabytes again here. Checkpoint patches
      // are hashed once per distinct fetched result.
      blobSha:
        reviewingLocal && localChanges.data && localScope
          ? `revision:${localScope}`
          : comparing && comparison.data
            ? "revision:comparison"
            : activeDiffParser.identify(
                normalizedPatch,
                activeCheckpointDiffQuery.data ?? undefined,
              ),
    };
    const cacheOptions = {
      weight: normalizedPatch.length,
      // Each completed turn makes a new conversation key; its parse replaces the
      // thread's previous conversation parse instead of waiting for eviction.
      ...(!comparing && !reviewingLocal && !selectedTurn && activeThreadId
        ? { slot: `conversation:${activeThread?.environmentId ?? ""}:${activeThreadId}` }
        : {}),
    };
    const cached = renderablePatchCache.get(cacheKey);
    if (cached) {
      activeDiffParser.parse(normalizedPatch, parseScope, cached.patch);
      return { content: cached, pendingParse: null };
    }
    if (normalizedPatch.length >= OFF_THREAD_DIFF_PARSE_MIN_CHARS) {
      return {
        content: EMPTY_PARSED_DIFF_CONTENT,
        pendingParse: { cacheKey, cacheOptions, source: normalizedPatch },
      };
    }
    const patch = activeDiffParser.parse(normalizedPatch, parseScope);
    const content: ParsedDiffContent = { patch, files: sortRenderableFiles(patch) };
    if (patch) {
      renderablePatchCache.set(cacheKey, content, cacheOptions);
    }
    return { content, pendingParse: null };
  }, [
    activeCheckpointDiffQuery.data,
    activeDiffParser,
    activeThread?.environmentId,
    activeThreadId,
    comparing,
    comparison.data,
    reviewingLocal,
    comparisonRevision,
    conversationCacheScope,
    fileIndexedDiff,
    localChanges.data,
    localScope,
    selectedPatch,
    selectedTurn,
  ]);
  // Large patches parse in a worker; the panel shows its loading state meanwhile.
  useEffect(() => {
    if (!pendingParse) return;
    let current = true;
    void getOffThreadDiffParser()
      .parse(pendingParse.source, DIFF_PANEL_PARSE_SCOPE)
      .then((patch) => {
        const content: ParsedDiffContent = { patch, files: sortRenderableFiles(patch) };
        // Cached even when the selection moved on: going back is then instant.
        if (patch)
          renderablePatchCache.set(pendingParse.cacheKey, content, pendingParse.cacheOptions);
        if (!current) return;
        activeDiffParser.parse(pendingParse.source, DIFF_PANEL_PARSE_SCOPE, patch);
        setOffThreadParsed({
          source: pendingParse.source,
          key: buildDiffParseCacheKey(pendingParse.cacheKey),
          content,
        });
      });
    return () => {
      current = false;
    };
  }, [activeDiffParser, pendingParse]);
  const offThreadContent =
    pendingParse &&
    offThreadParsed &&
    offThreadParsed.source === pendingParse.source &&
    offThreadParsed.key === buildDiffParseCacheKey(pendingParse.cacheKey)
      ? offThreadParsed.content
      : null;
  const renderableContent = offThreadContent ?? parsedContent;
  const parsingOffThread = pendingParse !== null && offThreadContent === null;
  const renderablePatch = renderableContent.patch;
  const renderableFiles = renderableContent.files;

  // Find can ask again before the unfolded file renders, so this never folds (T3 Code).
  const unfoldDiffFile = useCallback((fileKey: string) => {
    setCollapsedDiffFileKeys((current) => {
      if (!current.has(fileKey)) return current;
      const next = new Set(current);
      next.delete(fileKey);
      return next;
    });
  }, []);
  const revealDiffSearchMatch = useCallback(
    async (match: DiffSearchMatch, signal: AbortSignal) => {
      const fileDiff = renderableFiles[match.fileIndex];
      if (!fileDiff) return;
      unfoldDiffFile(buildFileDiffRenderKey(fileDiff));
      // The unfold commits before the next frame.
      await nextFrame();
      const root = patchViewportRef.current;
      const fileElement = root?.querySelector<HTMLElement>(
        `[data-diff-file-index="${match.fileIndex}"]`,
      );
      const scroller = root?.querySelector<HTMLElement>(".diff-render-surface");
      if (signal.aborted || !fileElement || !scroller) return;
      if (match.side === undefined || match.lineNumber === undefined) {
        fileElement.scrollIntoView({ block: "nearest", behavior: "instant" });
        return;
      }
      if (fileElement.querySelector("diffs-container") && !hasRenderedDiffRows(fileElement)) {
        // A just-unfolded or not yet drawn file: bring it in and let pierre draw its rows,
        // which waits for the highlighter (cold on a first search).
        fileElement.scrollIntoView({ block: "start", behavior: "instant" });
        await waitForRenderedDiffRows(fileElement, signal);
        if (signal.aborted) return;
      }
      const line = await revealDiffLine({
        scroller,
        fileElement,
        side: match.side,
        line: match.lineNumber,
        signal,
      });
      if (line || signal.aborted) return;
      // No row with that line number: fall back to the rendered row index.
      (
        findRenderedDiffLineElement({ fileElement, match, renderMode: diffRenderMode }) ??
        fileElement
      ).scrollIntoView({ block: "center", behavior: "instant" });
    },
    [diffRenderMode, renderableFiles, unfoldDiffFile],
  );
  const diffSearchFilePathOf = useCallback(
    (fileIndex: number) => {
      const fileDiff = renderableFiles[fileIndex];
      return fileDiff ? resolveFileDiffPath(fileDiff) : "";
    },
    [renderableFiles],
  );
  const renderableFileEntries = useMemo(
    () => renderableFiles.map((fileDiff, fileIndex) => ({ fileDiff, fileIndex })),
    [renderableFiles],
  );
  const diffFind = useDiffSearch({
    files: renderableFiles,
    rootRef: patchViewportRef,
    renderMode: diffRenderMode,
    highlightName: DIFF_SEARCH_HIGHLIGHT_NAME,
    paintCurrent: !isPhonePresentation,
    revealMatch: revealDiffSearchMatch,
    filePathOf: diffSearchFilePathOf,
  });
  const clearDiffSearch = diffFind.clear;
  const resetDiffSearch = diffFind.reset;
  // An invalid pattern does not filter; files a partial search did not reach stay listed.
  const filteredFileEntries = useMemo(() => {
    if (!diffFind.active) return renderableFileEntries;
    return diffFind.listedFileIndexes.map((index) => ({
      fileDiff: renderableFiles[index]!,
      fileIndex: index,
    }));
  }, [diffFind.active, diffFind.listedFileIndexes, renderableFileEntries, renderableFiles]);
  // Folded files are done: previous/next hunk and the scrollbar markers pass them by.
  const hunkAnchors = useMemo(
    () =>
      buildDiffHunkAnchors(
        filteredFileEntries,
        diffRenderMode === "split" ? "split" : "unified",
        (fileIndex) => {
          const fileDiff = renderableFiles[fileIndex];
          return !fileDiff || collapsedDiffFileKeys.has(buildFileDiffRenderKey(fileDiff));
        },
      ),
    [collapsedDiffFileKeys, diffRenderMode, filteredFileEntries, renderableFiles],
  );
  const hunkNavigation = useDiffHunkNavigation({
    viewportRef: patchViewportRef,
    anchors: hunkAnchors,
    enabled: diffOpen && !isPhonePresentation,
  });
  // Read file by file: a file not loaded yet has hunks nobody can see, so
  // previous/next hunk and a search load the rest of the files first (D6).
  const pendingDiffFileCount = fileIndexedDiff?.pendingCount ?? 0;
  const requestAllDiffFiles = fileIndexedDiff?.requestAll;
  const [queuedHunkStep, setQueuedHunkStep] = useState<1 | -1 | null>(null);
  const goToHunk = hunkNavigation.go;
  const goToDiffHunk = useCallback(
    (direction: 1 | -1) => {
      if (pendingDiffFileCount === 0) {
        goToHunk(direction);
        return;
      }
      requestAllDiffFiles?.();
      setQueuedHunkStep(direction);
    },
    [goToHunk, pendingDiffFileCount, requestAllDiffFiles],
  );
  useEffect(() => {
    if (queuedHunkStep === null || pendingDiffFileCount > 0) return;
    setQueuedHunkStep(null);
    // The loaded files' rows render before the step measures them.
    void nextFrame().then(() => goToHunk(queuedHunkStep));
  }, [goToHunk, pendingDiffFileCount, queuedHunkStep]);
  const diffSearchActive = diffFind.active;
  useEffect(() => {
    if (diffSearchActive && pendingDiffFileCount > 0) requestAllDiffFiles?.();
  }, [diffSearchActive, pendingDiffFileCount, requestAllDiffFiles]);
  const diffFilesLoadingNotice =
    fileIndexedDiff && pendingDiffFileCount > 0 && (diffSearchActive || queuedHunkStep !== null)
      ? `Loading ${fileIndexedDiff.fileCount - pendingDiffFileCount} of ${fileIndexedDiff.fileCount} files…`
      : null;
  const findSurface = useDiffFindSurface({
    onFind: diffFind.focusFind,
    onHunk: goToDiffHunk,
    // The frozen phone tier keeps today's bar: no find key.
    enabled: !isPhonePresentation && renderablePatch?.kind === "files",
    scope: activeThread
      ? { environmentId: activeThread.environmentId, projectId: activeThread.projectId }
      : null,
    threadRef: routeThreadRef ?? null,
  });

  const navigationPaths = useMemo(
    () => filteredFileEntries.map(({ fileDiff }) => resolveFileDiffPath(fileDiff)),
    [filteredFileEntries],
  );
  const fileNavigation = useDiffFileNavigation(
    patchViewportRef,
    navigationPaths,
    diffOpen && !isPhonePresentation,
  );
  // Totals describe this patch, not the checkout's status.
  const patchTotals = useMemo(
    () => fileIndexedDiff?.totals ?? diffPatchTotals(renderableFiles),
    [fileIndexedDiff?.totals, renderableFiles],
  );
  const listedFileKeys = useMemo(
    () => filteredFileEntries.map(({ fileDiff }) => buildFileDiffRenderKey(fileDiff)),
    [filteredFileEntries],
  );
  const allListedFilesCollapsed = areAllDiffFilesCollapsed(listedFileKeys, collapsedDiffFileKeys);
  const toggleAllListedFilesCollapsed = useCallback(
    () => setCollapsedDiffFileKeys((current) => toggleAllDiffFiles(listedFileKeys, current)),
    [listedFileKeys],
  );
  // The tree lists what the diff lists (find filters both); a path listed twice (a type
  // change is a deletion and an addition) has one row, which reveals its first file.
  const fileTreeFiles = useMemo<FileTreeFiles | null>(() => {
    if (!fileTreeOpen) return null;
    const byPath = new Map<string, { readonly status: PullRequestFileStatus }>();
    for (const { fileDiff } of filteredFileEntries) {
      const path = resolveFileDiffPath(fileDiff);
      if (!byPath.has(path)) byPath.set(path, { status: fileStatusOf(fileDiff) });
    }
    const paths = [...byPath.keys()];
    return { paths, byPath, tree: buildReviewFileTree(paths) };
  }, [fileTreeOpen, filteredFileEntries]);

  useEffect(() => {
    if (renderableFiles.length === 0) {
      setCollapsedDiffFileKeys((current) => (current.size === 0 ? current : new Set()));
      return;
    }

    const visibleFileKeys = new Set(renderableFiles.map(buildFileDiffRenderKey));
    setCollapsedDiffFileKeys((current) => {
      const next = new Set([...current].filter((fileKey) => visibleFileKeys.has(fileKey)));
      return next.size === current.size ? current : next;
    });
  }, [renderableFiles]);

  useEffect(() => {
    if (diffOpen && !previousDiffOpenRef.current) {
      setDiffWordWrap(isPhonePresentation ? true : settings.diffWordWrap);
      setDiffIgnoreWhitespace(settings.diffIgnoreWhitespace);
      // Search options last while the panel stays open, not across openings.
      resetDiffSearch();
    }
    previousDiffOpenRef.current = diffOpen;
  }, [
    diffOpen,
    isPhonePresentation,
    resetDiffSearch,
    settings.diffIgnoreWhitespace,
    settings.diffWordWrap,
  ]);

  useEffect(() => {
    clearDiffSearch();
  }, [clearDiffSearch, selectedTurnId]);

  useEffect(() => {
    if (!selectedFilePath || !patchViewportRef.current) {
      consumedFileJumpRef.current = null;
      return;
    }
    const request = JSON.stringify([
      activeThread?.environmentId,
      activeThreadId,
      selectedTurnId,
      selectedFilePath,
    ]);
    // A patch refresh must not replay a consumed route jump after the user scrolls.
    if (!isPhonePresentation && consumedFileJumpRef.current === request) return;
    if (!renderableFiles.some((file) => resolveFileDiffPath(file) === selectedFilePath)) return;
    const target = Array.from(
      patchViewportRef.current.querySelectorAll<HTMLElement>("[data-diff-file-path]"),
    ).find((element) => element.dataset.diffFilePath === selectedFilePath);
    if (target) {
      target.scrollIntoView({ block: "nearest" });
      consumedFileJumpRef.current = request;
    }
  }, [
    activeThread?.environmentId,
    activeThreadId,
    isPhonePresentation,
    selectedFilePath,
    selectedTurnId,
    renderableFiles,
  ]);

  const diffEnvironmentId = activeThread?.environmentId;
  const openDiffFileInEditor = useCallback(
    (filePath: string, lineNumber?: number) => {
      const workspacePath = repositoryPathToWorkspacePath(filePath, diffWorkspacePrefix);
      const target = resolveDiffOpenInEditorTarget({
        // A file outside the thread's folder resolves against the repository.
        cwd: workspacePath === null ? (diffRepositoryRoot ?? activeCwd) : activeCwd,
        filePath: workspacePath ?? filePath,
        lineNumber,
      });
      openPathInEditorWithToast(diffEnvironmentId, target);
    },
    [activeCwd, diffEnvironmentId, diffRepositoryRoot, diffWorkspacePrefix],
  );
  const toggleDiffFileCollapsed = useCallback((fileKey: string) => {
    setCollapsedDiffFileKeys((current) => {
      const next = new Set(current);
      if (next.has(fileKey)) {
        next.delete(fileKey);
      } else {
        next.add(fileKey);
      }
      return next;
    });
  }, []);

  const selectTurn = (turnId: TurnId) => {
    if (!activeThread) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(activeThread.environmentId, activeThread.id)),
      search: (previous) => {
        const rest = stripDiffSearchParams(previous);
        return { ...rest, diff: "1", diffTurnId: turnId };
      },
    });
  };
  const selectWholeConversation = () => {
    if (!activeThread) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(activeThread.environmentId, activeThread.id)),
      search: (previous) => {
        const rest = stripDiffSearchParams(previous);
        return { ...rest, diff: "1" };
      },
    });
  };
  const updateTurnStripScrollState = useCallback(() => {
    const element = turnStripRef.current;
    if (!element) {
      setCanScrollTurnStripLeft(false);
      setCanScrollTurnStripRight(false);
      return;
    }

    const maxScrollLeft = Math.max(0, element.scrollWidth - element.clientWidth);
    setCanScrollTurnStripLeft(element.scrollLeft > 4);
    setCanScrollTurnStripRight(element.scrollLeft < maxScrollLeft - 4);
  }, []);
  const scrollTurnStripBy = useCallback((offset: number) => {
    const element = turnStripRef.current;
    if (!element) return;
    element.scrollBy({ left: offset, behavior: "smooth" });
  }, []);
  const onTurnStripWheel = useCallback((event: ReactWheelEvent<HTMLDivElement>) => {
    const element = turnStripRef.current;
    if (!element) return;
    if (element.scrollWidth <= element.clientWidth + 1) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;

    event.preventDefault();
    element.scrollBy({ left: event.deltaY, behavior: "auto" });
  }, []);

  useEffect(() => {
    const element = turnStripRef.current;
    if (!element) return;

    const frameId = window.requestAnimationFrame(() => updateTurnStripScrollState());
    const onScroll = () => updateTurnStripScrollState();

    element.addEventListener("scroll", onScroll, { passive: true });

    const resizeObserver = new ResizeObserver(() => updateTurnStripScrollState());
    resizeObserver.observe(element);

    return () => {
      window.cancelAnimationFrame(frameId);
      element.removeEventListener("scroll", onScroll);
      resizeObserver.disconnect();
    };
  }, [updateTurnStripScrollState]);

  useEffect(() => {
    const frameId = window.requestAnimationFrame(() => updateTurnStripScrollState());
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [orderedTurnDiffSummaries, selectedTurnId, updateTurnStripScrollState]);

  useEffect(() => {
    const element = turnStripRef.current;
    if (!element) return;

    const selectedChip = element.querySelector<HTMLElement>("[data-turn-chip-selected='true']");
    selectedChip?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: "smooth",
    });
  }, [selectedTurn?.turnId, selectedTurnId]);

  const headerRow = (
    <>
      <div className="relative min-w-0 flex-1 [-webkit-app-region:no-drag]">
        {/* The overlaid scroll arrows and the `px-8` gutter they need are a
            fine-pointer affordance. On the phone surface the arrows measured
            24x24 — below the touch floor — and their gutter is what makes the
            strip unusable under text scaling: `px-8` resolves to 64px per side
            at a 32px root, which at 320px left the rail a 16px content window
            for an 87px chip (and, before the toolbar floor below was pinned in
            px rather than rem, no content window at all). The strip is
            touch-scrollable without the arrows. */}
        {isPhonePresentation ? null : (
          <>
            <button
              type="button"
              className={cn(
                "absolute left-0 top-1/2 z-20 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md border bg-background/90 text-muted-foreground transition-colors",
                canScrollTurnStripLeft
                  ? "border-border/70 hover:border-border hover:text-foreground"
                  : "cursor-not-allowed border-border/40 text-muted-foreground/40",
              )}
              onClick={() => scrollTurnStripBy(-180)}
              disabled={!canScrollTurnStripLeft}
              aria-label="Scroll turn list left"
            >
              <ChevronLeftIcon className="size-3.5" />
            </button>
            <button
              type="button"
              className={cn(
                "absolute right-0 top-1/2 z-20 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md border bg-background/90 text-muted-foreground transition-colors",
                canScrollTurnStripRight
                  ? "border-border/70 hover:border-border hover:text-foreground"
                  : "cursor-not-allowed border-border/40 text-muted-foreground/40",
              )}
              onClick={() => scrollTurnStripBy(180)}
              disabled={!canScrollTurnStripRight}
              aria-label="Scroll turn list right"
            >
              <ChevronRightIcon className="size-3.5" />
            </button>
          </>
        )}
        <div
          ref={turnStripRef}
          className={cn(
            "turn-chip-strip flex gap-1 overflow-x-auto py-0.5",
            isPhonePresentation ? "px-1" : "px-8",
          )}
          style={
            // The fade mask marks the arrow gutters, so it goes with them.
            !isPhonePresentation && (canScrollTurnStripLeft || canScrollTurnStripRight)
              ? {
                  maskImage: `linear-gradient(to right, ${canScrollTurnStripLeft ? "transparent 24px, black 72px" : "black"}, ${canScrollTurnStripRight ? "black calc(100% - 72px), transparent calc(100% - 24px)" : "black"})`,
                }
              : undefined
          }
          onWheel={onTurnStripWheel}
        >
          <button
            type="button"
            className={cn("shrink-0 rounded-md", isPhonePresentation && "min-h-[44px]")}
            onClick={() => {
              if (!isPhonePresentation) {
                comparison.setSelection(null);
                setLocalScope(null);
              }
              selectWholeConversation();
            }}
            data-turn-chip-selected={!comparing && !reviewingLocal && selectedTurnId === null}
          >
            <div
              className={cn(
                "rounded-md border px-2 py-1 text-left transition-colors",
                // The chip is the tap target, so the phone surface sizes the
                // real box to the touch floor. Slop cannot do it here: the
                // strip is `overflow-x: auto`, which forces the block axis to
                // `auto` too and clips anything escaping the chip's border box.
                isPhonePresentation && "flex min-h-[44px] items-center",
                !comparing && !reviewingLocal && selectedTurnId === null
                  ? "border-border bg-accent text-accent-foreground"
                  : "border-border/70 bg-background/70 text-muted-foreground/80 hover:border-border hover:text-foreground/80",
              )}
            >
              <div className="text-[10px] leading-tight font-medium">All turns</div>
            </div>
          </button>
          {orderedTurnDiffSummaries.map((summary) => (
            <button
              key={summary.turnId}
              type="button"
              className={cn("shrink-0 rounded-md", isPhonePresentation && "min-h-[44px]")}
              onClick={() => selectTurn(summary.turnId)}
              title={summary.turnId}
              data-turn-chip-selected={summary.turnId === selectedTurn?.turnId}
            >
              <div
                className={cn(
                  "rounded-md border px-2 py-1 text-left transition-colors",
                  isPhonePresentation && "flex min-h-[44px] items-center",
                  summary.turnId === selectedTurn?.turnId
                    ? "border-border bg-accent text-accent-foreground"
                    : "border-border/70 bg-background/70 text-muted-foreground/80 hover:border-border hover:text-foreground/80",
                )}
              >
                <div className="flex items-center gap-1">
                  <span className="text-[10px] leading-tight font-medium">
                    Turn{" "}
                    {summary.checkpointTurnCount ??
                      inferredCheckpointTurnCountByTurnId[summary.turnId] ??
                      "?"}
                  </span>
                  <span className="text-[9px] leading-tight opacity-70">
                    {formatShortTimestamp(summary.completedAt, settings.timestampFormat)}
                  </span>
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
        {!isPhonePresentation && navigationPaths.length > 0 && (
          <div className="flex min-w-0 items-center gap-1" aria-label="Changed file navigation">
            <button
              type="button"
              className="rounded p-1 disabled:opacity-40"
              aria-label="Previous changed file"
              disabled={!fileNavigation.canPrevious}
              onClick={() => fileNavigation.jump(-1)}
            >
              <ChevronUpIcon className="size-4" />
            </button>
            <span
              className="max-w-32 truncate text-[11px]"
              title={fileNavigation.path ?? undefined}
              aria-live="polite"
              data-diff-active-file={fileNavigation.path}
            >
              {fileNavigation.index + 1}/{navigationPaths.length} {fileNavigation.path}
            </span>
            <button
              type="button"
              className="rounded p-1 disabled:opacity-40"
              aria-label="Next changed file"
              disabled={!fileNavigation.canNext}
              onClick={() => fileNavigation.jump(1)}
            >
              <ChevronDownIcon className="size-4" />
            </button>
          </div>
        )}
        {/* Split view is meaningless at phone width: the toolbar reduces to
            wrap and whitespace toggles (the turn strip stays as file nav). */}
        {isPhonePresentation ? null : (
          <ToggleGroup
            className="shrink-0"
            variant="outline"
            size="xs"
            value={[diffRenderMode]}
            onValueChange={(value) => {
              const next = value[0];
              if (next === "stacked" || next === "split") {
                setDiffRenderMode(next);
              }
            }}
          >
            <Toggle aria-label="Stacked diff view" value="stacked">
              <Rows3Icon className="size-3" />
            </Toggle>
            <Toggle aria-label="Split diff view" value="split">
              <Columns2Icon className="size-3" />
            </Toggle>
          </ToggleGroup>
        )}
        {/* The shared `pointer-coarse` hit slop on `Toggle` does not reach the
            floor here: this row is the flex sibling of an `overflow-x: auto`
            strip, and the measured outward reach from the 28px box was 32px
            wide. The phone surface therefore sizes the real box. */}
        <Toggle
          aria-label={diffWordWrap ? "Disable diff line wrapping" : "Enable diff line wrapping"}
          title={diffWordWrap ? "Disable line wrapping" : "Enable line wrapping"}
          variant="outline"
          size="xs"
          className={cn(isPhonePresentation && "min-h-[44px] min-w-[44px]")}
          pressed={diffWordWrap}
          onPressedChange={(pressed) => {
            setDiffWordWrap(Boolean(pressed));
          }}
        >
          <TextWrapIcon className="size-3" />
        </Toggle>
        <Toggle
          aria-label={
            reviewingLocal
              ? "Whitespace is included for staging"
              : diffIgnoreWhitespace
                ? "Show whitespace changes"
                : "Hide whitespace changes"
          }
          title={
            reviewingLocal
              ? "Staging always shows the exact patch, including whitespace."
              : diffIgnoreWhitespace
                ? "Show whitespace changes"
                : "Hide whitespace changes"
          }
          disabled={reviewingLocal}
          variant="outline"
          size="xs"
          className={cn(isPhonePresentation && "min-h-[44px] min-w-[44px]")}
          pressed={!reviewingLocal && diffIgnoreWhitespace}
          onPressedChange={(pressed) => {
            setDiffIgnoreWhitespace(Boolean(pressed));
          }}
        >
          <PilcrowIcon className="size-3" />
        </Toggle>
      </div>
    </>
  );

  return (
    <DiffPanelShell mode={mode} header={headerRow} surfaceProps={findSurface.props}>
      {comparing &&
        comparison.data &&
        activeThread &&
        blameSelection?.source === comparison.data.source && (
          <DiffLineBlame
            key={`${activeThread.environmentId}:${comparison.data.source.revision}:${blameSelection.file.name}:${blameSelection.side}:${blameSelection.line}`}
            environmentId={activeThread.environmentId}
            source={comparison.data.source}
            file={blameSelection.file}
            initialSide={blameSelection.side}
            initialLine={blameSelection.line}
            onClose={() => setBlameSelection(null)}
          />
        )}

      {!isPhonePresentation && activeThread && isGitRepo && (
        <DiffComparisonControls
          key={`${activeThread.environmentId}:${activeProject?.cwd}:${comparison.selection?.mode}:${comparison.selection?.target}:${comparison.selection?.ref}`}
          selection={comparing ? comparison.selection : null}
          data={comparing ? comparison.data : null}
          turnSelected={!reviewingLocal && !comparing}
          isLoading={comparing && comparison.isLoading}
          error={comparing ? comparison.error : null}
          refMoved={comparing && comparison.refMoved}
          workingTreeAvailable={comparison.workingTreeAvailable === true}
          onSelect={(selection) => {
            setLocalScope(null);
            comparison.setSelection(selection);
            selectWholeConversation();
          }}
          onRefresh={() => {
            void comparison.refresh();
          }}
        />
      )}
      {!isPhonePresentation && isGitRepo && activeThread && (
        <section
          aria-label="Local change review"
          className="shrink-0 border-b border-border px-3 py-2 text-xs"
        >
          <div className="flex flex-wrap items-center gap-2">
            {(["unstaged", "staged"] as const).map((scope) => (
              <button
                key={scope}
                type="button"
                className={cn(
                  "rounded border px-2 py-1",
                  reviewingLocal &&
                    localScope === scope &&
                    "border-foreground/30 bg-foreground/10 font-medium",
                )}
                aria-pressed={reviewingLocal && localScope === scope}
                onClick={() => {
                  setLocalScope(scope);
                  void navigate({
                    to: ".",
                    search: (previous) => ({
                      ...previous,
                      diffTurnId: undefined,
                      diffFilePath: undefined,
                    }),
                  });
                }}
              >
                {scope === "staged" ? "Staged changes" : "Unstaged changes"}
              </button>
            ))}
            {reviewingLocal && (
              <button
                type="button"
                className="rounded border px-2 py-1"
                disabled={
                  localChanges.isLoading || localChanges.isApplying || localChanges.isCommitting
                }
                onClick={() => void localChanges.refresh()}
              >
                Refresh local changes
              </button>
            )}
            {reviewingLocal && localScope === "staged" && localChanges.commitStaged && (
              <>
                <input
                  type="text"
                  className="min-w-40 flex-1 rounded border bg-transparent px-2 py-1"
                  aria-label="Commit message"
                  placeholder="Commit message (blank: generate)"
                  value={stagedCommitMessage}
                  disabled={localChanges.isCommitting}
                  onChange={(event) => setStagedCommitMessage(event.target.value)}
                />
                <button
                  type="button"
                  className="rounded border px-2 py-1 font-medium"
                  disabled={
                    localChanges.isLoading ||
                    localChanges.isApplying ||
                    localChanges.isCommitting ||
                    !localChanges.data?.stagedRevision ||
                    localChanges.data.staged.files.length === 0
                  }
                  title="Commit exactly these staged changes; unstaged edits stay in your working files."
                  onClick={() =>
                    void localChanges
                      .commitStaged?.(
                        { threadRef: scopeThreadRef(activeThread.environmentId, activeThread.id) },
                        stagedCommitMessage,
                      )
                      .then((committed) => {
                        if (committed) setStagedCommitMessage("");
                      })
                  }
                >
                  Commit staged
                </button>
              </>
            )}
          </div>
          {reviewingLocal && (
            <p className="mt-2 text-muted-foreground">
              {localScope === "staged"
                ? "HEAD → index. Unstage keeps your working files."
                : "Index → working files. Later agent edits appear here; refresh to read external changes."}{" "}
              {localChanges.commitStaged
                ? "Commit staged records exactly this index. Other commit actions stage their selected files first."
                : "Staging does not commit. Existing commit actions stage their selected files."}
              {localChanges.isApplying && <span role="status"> Updating index…</span>}
              {localChanges.isCommitting && <span role="status"> Committing staged changes…</span>}
              {localChanges.isLoading && <span role="status"> Refreshing local changes…</span>}
            </p>
          )}
          {reviewingLocal && localScope === "staged" && localChanges.commitError && (
            <p role="alert" className="mt-1 text-destructive">
              {localChanges.commitError}
            </p>
          )}
        </section>
      )}
      {!activeThread ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          Select a thread to inspect turn diffs.
        </div>
      ) : !isGitRepo ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          Turn diffs are unavailable because this project is not a git repository.
        </div>
      ) : !comparing && !reviewingLocal && orderedTurnDiffSummaries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          No completed turns yet.
        </div>
      ) : (
        <>
          <div
            ref={patchViewportRef}
            className="diff-panel-viewport flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            {checkpointDiffError && !renderablePatch && (
              <div className="px-3">
                <p role="alert" className="mb-2 text-[11px] text-red-500/80">
                  {checkpointDiffError}
                </p>
              </div>
            )}
            {!renderablePatch ? (
              !comparing &&
              !reviewingLocal &&
              (selectedTurnBeforeMove ||
                (!selectedTurn &&
                  checkpointFloor !== null &&
                  conversationCheckpointRange === null)) ? (
                <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
                  <p>
                    {selectedTurnBeforeMove
                      ? CHECKPOINT_BEFORE_MOVE_MESSAGE
                      : "No turns since this thread moved to another project."}
                  </p>
                </div>
              ) : isLoadingCheckpointDiff || parsingOffThread ? (
                <DiffPanelLoadingState
                  label={
                    reviewingLocal
                      ? "Loading local changes..."
                      : comparing
                        ? "Loading comparison..."
                        : "Loading checkpoint diff..."
                  }
                />
              ) : (
                <div className="flex flex-1 items-center justify-center px-3 py-2 text-xs text-muted-foreground/70">
                  <p>
                    {hasNoNetChanges
                      ? "No net changes in this selection."
                      : "No patch available for this selection."}
                  </p>
                </div>
              )
            ) : renderablePatch.kind === "files" ? (
              <>
                <DiffSearchBar
                  search={diffFind}
                  label="Search diff"
                  placeholder="Search files or hunks..."
                  presentation={isPhonePresentation ? "phone" : "desktop"}
                  onEscape={() => {
                    diffFind.clear();
                    if (isPhonePresentation) {
                      diffFind.inputRef.current?.blur();
                      return;
                    }
                    // Focus stays in the diff: the find key and keyboard scrolling keep working.
                    window.requestAnimationFrame(findSurface.focus);
                  }}
                />
                {diffFilesLoadingNotice ? (
                  <p role="status" className="px-3 pb-1 text-[11px] text-muted-foreground">
                    {diffFilesLoadingNotice}
                  </p>
                ) : null}
                {isPhonePresentation ? null : (
                  <DiffReviewToolbar
                    fileTreeOpen={fileTreeOpen}
                    onFileTreeOpenChange={setFileTreeOpen}
                    totals={patchTotals}
                    canPreviousHunk={hunkNavigation.canPrevious || pendingDiffFileCount > 0}
                    canNextHunk={hunkNavigation.canNext || pendingDiffFileCount > 0}
                    onHunk={goToDiffHunk}
                    allCollapsed={listedFileKeys.length === 0 ? null : allListedFilesCollapsed}
                    onToggleCollapseAll={toggleAllListedFilesCollapsed}
                  />
                )}
                {filteredFileEntries.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center px-3 py-2 text-xs text-muted-foreground/70">
                    <p>No files match &ldquo;{diffFind.query}&rdquo;.</p>
                  </div>
                ) : (
                  <div className="flex min-h-0 min-w-0 flex-1">
                    {fileTreeFiles && (
                      <FileTreePane
                        className="w-[min(40%,15rem)] shrink-0 border-r border-border/60"
                        files={fileTreeFiles}
                        currentPath={fileNavigation.path}
                        onSelectFile={fileNavigation.reveal}
                        filterRef={fileTreeFilterRef}
                        filterKeyHint={null}
                      />
                    )}
                    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                      <Virtualizer
                        className={cn(
                          // Focusable for find and keyboard scrolling: a ring only when focus came
                          // from the keyboard (Escape in the find field), none after a click.
                          "diff-render-surface min-h-0 flex-1 overflow-auto px-2 pb-2 outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/70",
                          // Horizontal diff overflow belongs to the code block the
                          // renderer scrolls itself. On the phone surface the file
                          // list must not become a second horizontal scroller and
                          // must not chain a horizontal swipe outward to the page
                          // (which is a back-navigation gesture on a phone), so it
                          // scrolls on one axis and contains overscroll on the
                          // other. Desktop keeps `overflow: auto` on both axes.
                          isPhonePresentation &&
                            "overflow-x-hidden overflow-y-auto overscroll-x-contain",
                        )}
                        config={{
                          overscrollSize: 600,
                          intersectionObserverMargin: 1200,
                        }}
                      >
                        {filteredFileEntries.map(({ fileDiff, fileIndex }) => {
                          const filePath = resolveFileDiffPath(fileDiff);
                          const localFile =
                            reviewingLocal &&
                            localScope &&
                            renderablePatch?.kind === "files" &&
                            renderablePatch.files.length ===
                              localChanges.data?.[localScope].files.length
                              ? localChanges.data[localScope].files[
                                  renderablePatch.files.indexOf(fileDiff)
                                ]
                              : undefined;
                          const fileKey = buildFileDiffRenderKey(fileDiff);
                          const themedFileKey = `${fileKey}:${resolvedTheme}`;
                          const collapsed = collapsedDiffFileKeys.has(fileKey);
                          const pendingFile = pendingDiffFileOf(fileDiff);
                          if (pendingFile) {
                            return (
                              <div
                                key={fileKey}
                                data-diff-file-path={filePath}
                                data-diff-file-index={fileIndex}
                                className="diff-render-file mb-2 first:mt-2 last:mb-0"
                              >
                                <PendingDiffFile
                                  pending={pendingFile}
                                  path={filePath}
                                  collapsed={collapsed}
                                  onToggleCollapsed={() => toggleDiffFileCollapsed(fileKey)}
                                  onNeeded={() => fileIndexedDiff?.request([fileDiff])}
                                />
                              </div>
                            );
                          }
                          const filePick =
                            fileReferencePicker.pick?.fileKey === fileKey
                              ? fileReferencePicker.pick
                              : null;
                          // Lines go to the chat under the path the agent sees;
                          // a file outside the thread's folder cannot be named.
                          const referencePath = repositoryPathToWorkspacePath(
                            filePath,
                            diffWorkspacePrefix,
                          );
                          const pickPath =
                            fileReferencePicker.available &&
                            referencePath !== null &&
                            normalizeFileReferencePath(referencePath) !== null
                              ? referencePath
                              : null;
                          return (
                            <div
                              key={themedFileKey}
                              data-diff-file-path={filePath}
                              data-diff-file-index={fileIndex}
                              className="diff-render-file group/diff-file mb-2 rounded-md first:mt-2 last:mb-0"
                              // Open-in-editor fires a local RPC that cannot
                              // succeed from a phone; the phone surface renders
                              // the title as plain text instead of a dead tap.
                              onClickCapture={
                                isPhonePresentation
                                  ? undefined
                                  : (event) => {
                                      const nativeEvent = event.nativeEvent as MouseEvent;
                                      const composedPath = nativeEvent.composedPath?.() ?? [];
                                      const clickedHeader = composedPath.some((node) => {
                                        if (!(node instanceof Element)) return false;
                                        return node.hasAttribute("data-title");
                                      });
                                      if (!clickedHeader) return;
                                      openDiffFileInEditor(filePath);
                                    }
                              }
                            >
                              <FileDiff
                                fileDiff={fileDiff}
                                lineAnnotations={
                                  filePick
                                    ? [
                                        {
                                          side: fileLineSelectionSide(filePick.selection),
                                          lineNumber: filePick.selection.lineEnd,
                                        },
                                      ]
                                    : NO_FILE_ANNOTATIONS
                                }
                                selectedLines={
                                  filePick ? fileLineSelectionRange(filePick.selection) : null
                                }
                                renderAnnotation={() =>
                                  filePick ? (
                                    <FileReferenceNoteComposer
                                      key={filePick.id}
                                      title={formatFileReferenceTitle(filePick.selection)}
                                      restoreComment={fileReferencePicker.restoreComment}
                                      onCommentChange={fileReferencePicker.rememberComment}
                                      onCancel={fileReferencePicker.cancel}
                                      onAdd={(comment) =>
                                        fileReferencePicker.add(
                                          diffFileReference({
                                            fileDiff,
                                            selection: filePick.selection,
                                            comment,
                                          }),
                                        )
                                      }
                                    />
                                  ) : null
                                }
                                renderHeaderMetadata={() =>
                                  reviewingLocal && localScope && localFile ? (
                                    <DiffStagingActions
                                      key={`${localChanges.data?.revision}:${localFile.id}`}
                                      scope={localScope}
                                      file={localFile}
                                      name={filePath}
                                      disabled={
                                        localChanges.isLoading ||
                                        localChanges.isApplying ||
                                        localChanges.isCommitting ||
                                        !!localChanges.error
                                      }
                                      onApply={(input) => {
                                        void localChanges.apply(input);
                                      }}
                                    />
                                  ) : comparing && comparison.data ? (
                                    <button
                                      type="button"
                                      className="rounded px-2 py-1 text-xs hover:bg-foreground/10"
                                      aria-label={`Blame line in ${fileDiff.name}`}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        if (comparison.data)
                                          setBlameSelection({
                                            source: comparison.data.source,
                                            file: fileDiff,
                                            side: "base",
                                            line: fileDiff.hunks[0]?.deletionStart || 1,
                                          });
                                      }}
                                    >
                                      Line blame
                                    </button>
                                  ) : null
                                }
                                renderHeaderPrefix={() => (
                                  <button
                                    type="button"
                                    className={cn(
                                      "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent p-0 transition-colors hover:bg-foreground/10 focus-visible:outline-hidden",
                                      // Phone: the 44px floor comes from the real
                                      // box, not from hit slop. The previous
                                      // `after:size-11` expansion measured 32x32
                                      // of outward reach here, because
                                      // `.diff-render-file` is `overflow: clip`
                                      // and the file header row clips again — a
                                      // bounding-box or computed-style assertion
                                      // on the pseudo-element cannot see that.
                                      isPhonePresentation && "size-[44px]",
                                      getDiffCollapseIconClassName(fileDiff),
                                    )}
                                    aria-label={
                                      collapsed ? `Expand ${filePath}` : `Collapse ${filePath}`
                                    }
                                    aria-expanded={!collapsed}
                                    title={collapsed ? "Expand diff" : "Collapse diff"}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      toggleDiffFileCollapsed(fileKey);
                                    }}
                                  >
                                    {collapsed ? (
                                      <ChevronRightIcon className="size-4" />
                                    ) : (
                                      <ChevronDownIcon className="size-4" />
                                    )}
                                  </button>
                                )}
                                options={{
                                  collapsed,
                                  diffStyle: diffRenderMode === "split" ? "split" : "unified",
                                  // Applies only without highlight workers: the pool's own options
                                  // (word-level, see diffWorkerPool.ts) win while it runs, and the
                                  // main thread skips the word diff.
                                  lineDiffType: "none",
                                  overflow: diffWordWrap ? "wrap" : "scroll",
                                  theme: resolveDiffThemeName(resolvedTheme),
                                  themeType: resolvedTheme as DiffThemeType,
                                  unsafeCSS: isPhonePresentation
                                    ? DIFF_PANEL_PHONE_UNSAFE_CSS
                                    : DIFF_PANEL_UNSAFE_CSS,
                                  lineHoverHighlight: "number",
                                  ...(pickPath !== null
                                    ? {
                                        enableGutterUtility: true,
                                        onGutterUtilityClick: (range: SelectedLineRange) =>
                                          fileReferencePicker.open(
                                            fileKey,
                                            diffLineSelection(fileDiff, pickPath, range),
                                          ),
                                      }
                                    : {}),
                                  ...(comparing && comparison.data
                                    ? {
                                        onLineClick: (line) => {
                                          if (
                                            line.numberColumn ||
                                            !window.getSelection()?.isCollapsed
                                          )
                                            return;
                                          const side =
                                            line.annotationSide === "deletions" ? "base" : "head";
                                          // Working-file lines have no commit to blame.
                                          if (side === "head" && comparingWorkingTree) return;
                                          if (comparison.data)
                                            setBlameSelection({
                                              source: comparison.data.source,
                                              file: fileDiff,
                                              side,
                                              line: line.lineNumber,
                                            });
                                        },
                                      }
                                    : {}),
                                  // Line-number editor-open taps are suppressed on
                                  // the phone surface (same RPC constraint as the
                                  // title click above).
                                  ...(isPhonePresentation
                                    ? {}
                                    : {
                                        onLineNumberClick: ({
                                          lineNumber,
                                        }: {
                                          lineNumber: number;
                                        }) => {
                                          openDiffFileInEditor(filePath, lineNumber);
                                        },
                                      }),
                                }}
                              />
                              {!collapsed && activeThread && imagePreviewCwd ? (
                                <DiffImagePreview
                                  environmentId={activeThread.environmentId}
                                  cwd={imagePreviewCwd}
                                  fileDiff={fileDiff}
                                  afterIsWorkingTree={afterIsWorkingTree}
                                />
                              ) : null}
                            </div>
                          );
                        })}
                      </Virtualizer>
                      {isPhonePresentation ? null : (
                        <DiffChangeMarkers
                          viewportRef={patchViewportRef}
                          anchors={hunkAnchors}
                          onReveal={(index) => void hunkNavigation.reveal(index)}
                        />
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="flex-1 overflow-auto p-2">
                <div className="space-y-2">
                  <p className="text-[11px] text-muted-foreground/75">{renderablePatch.reason}</p>
                  <pre
                    className={cn(
                      "max-h-[72vh] rounded-md border border-border/70 bg-background/70 p-3 font-mono text-[11px] leading-relaxed text-muted-foreground/90",
                      diffWordWrap
                        ? "overflow-auto whitespace-pre-wrap wrap-break-word"
                        : "overflow-auto",
                    )}
                  >
                    {renderablePatch.text}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </DiffPanelShell>
  );
}
