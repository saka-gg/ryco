// Keep the full page, including its styles, in the lazy route chunk.
import "../styles/automations.css";

import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { definitionWithEnabled, scheduleRetryState } from "@ryco/client-runtime/state/agentControl";
import type { AgentControlProposalId, AutomationCentreRun } from "@ryco/contracts";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from "react";

import { useEvent } from "../../../hooks/useEvent";
import { useTranslation } from "../../../i18n";
import { useLogicalProjectSnapshots } from "../../../hooks/useLogicalProjectSnapshots";
import type { SidebarProjectSnapshot } from "../../../sidebarProjectGrouping";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { displayProjectPath } from "../../projects/projectsModel.logic";
import { SidebarInset } from "../../ui/sidebar";
import { toastManager } from "../../ui/toast";
import type { AutomationsSearch } from "../automationsSearch";
import { resolveAutomationsProject } from "../data/automationsProject.logic";
import {
  readLastAutomationsProject,
  rememberAutomationsProject,
} from "../data/automationsProjectStorage";
import {
  dismissLapsedScheduleProposal,
  useLapsedScheduleProposals,
} from "../data/useLapsedScheduleProposals";
import {
  useProjectAutomations,
  type ProjectAutomationsCheckout,
} from "../data/useProjectAutomations";
import { useChatsAutomationSnapshot } from "../data/useChatsAutomationSnapshot";
import { isChatsAutomationSnapshot } from "../data/chatsAutomationScope.logic";
import { AutomationsPageBar, AutomationsPageHeader } from "./AutomationsPageHeader";
import { EMPTY_NEW_SELECTOR, EmptyProjectState, UnavailableState, UndoBar } from "./SchedulePanes";
import { ScheduleDetail } from "./ScheduleDetail";
import { SCHEDULE_ROW_ATTRIBUTE, ScheduleList } from "./ScheduleList";
import { useMinuteNow } from "./clock";
import type { ScheduleActions } from "./scheduleControls";
import {
  deriveDialogRows,
  dialogLimit,
  dialogListSections,
  dialogQueueLine,
  dialogRowKey,
  flattenDialogRows,
  liveProjectCounts,
  newScheduleCheckout,
  resolveDialogRequest,
  resolveDialogSelection,
  type ApprovalKind,
  type DialogRow,
} from "@ryco/client-runtime/state/automations/dialogModel";
import type {
  ScheduleEditorConfirm,
  ScheduleEditorDraftState,
  ScheduleEditorSavedResult,
  ScheduleEditorSlotProps,
  ScheduleEditorSource,
} from "./editorContract";
import { ScheduleEditor } from "./editor/ScheduleEditor";
import { animatePaneIn, landOnRow, retirePane, type PaneTransition } from "./paneMotion";
import { useApprovalNotices } from "./useApprovalNotices";

/** Keys that move through the list and the run history. */
const MOVE_KEYS: ReadonlySet<string> = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);

function findRow(root: HTMLElement | null, key: string | null): HTMLElement | null {
  if (!root || !key) return null;
  // Compared, not selected: keys hold a control character.
  return (
    Array.from(root.querySelectorAll<HTMLElement>(`[${SCHEDULE_ROW_ATTRIBUTE}]`)).find(
      (row) => row.getAttribute(SCHEDULE_ROW_ATTRIBUTE) === key,
    ) ?? null
  );
}

/** Initial focus and recovery when the focused control disappears. */
function defaultFocusTarget(root: HTMLElement): HTMLElement {
  const field = root.querySelector<HTMLElement>(".ad-pane-editor:not(.is-leaving) input");
  if (field) return field;
  const selected = root.querySelector<HTMLElement>(
    `[${SCHEDULE_ROW_ATTRIBUTE}][aria-selected="true"]`,
  );
  if (selected) return selected;
  const emptyNew = root.querySelector<HTMLElement>(EMPTY_NEW_SELECTOR);
  if (emptyNew) return emptyNew;
  const newButton = root.querySelector<HTMLElement>('.ad-head [data-act="new"]');
  if (newButton?.offsetParent && !newButton.hasAttribute("disabled")) return newButton;
  return root;
}

export interface AutomationsPageProps {
  readonly search: AutomationsSearch;
  readonly onSearchChange: (next: AutomationsSearch, options?: { replace?: boolean }) => void;
  readonly editorComponent?: ComponentType<ScheduleEditorSlotProps>;
}

export function AutomationsPage(props: AutomationsPageProps) {
  const t = useTranslation(automationsMessages);
  const { snapshots: projectSnapshots } = useLogicalProjectSnapshots();
  const chatsSnapshot = useChatsAutomationSnapshot();
  const snapshots = useMemo(
    () => (chatsSnapshot ? [...projectSnapshots, chatsSnapshot] : projectSnapshots),
    [chatsSnapshot, projectSnapshots],
  );
  const [last, setLast] = useState(readLastAutomationsProject);
  const snapshot = resolveAutomationsProject(snapshots, props.search, last);
  useEffect(() => {
    if (
      !snapshot ||
      (last?.projectKey === snapshot.projectKey &&
        last.environmentId === snapshot.environmentId &&
        last.projectId === snapshot.id)
    )
      return;
    const project = {
      projectKey: snapshot.projectKey,
      environmentId: snapshot.environmentId,
      projectId: snapshot.id,
    };
    setLast(project);
    rememberAutomationsProject(project);
  }, [snapshot, last]);
  const missing = props.search.project !== undefined && snapshots.length > 0;
  return (
    <SidebarInset
      data-slot="automations-page"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground"
    >
      {snapshot ? (
        <AutomationsPageBody {...props} snapshots={snapshots} snapshot={snapshot} />
      ) : (
        <div className="ad-root">
          <AutomationsPageBar />
          <div className="ad-empty">
            <h2>{missing ? t("empty.unavailable") : t("empty.noProjects")}</h2>
            {missing ? (
              <button type="button" className="ad-link" onClick={() => props.onSearchChange({})}>
                {t("empty.showProjects")}
              </button>
            ) : (
              <p>{t("empty.noProjectsBody")}</p>
            )}
          </div>
        </div>
      )}
    </SidebarInset>
  );
}

function rowSearch(item: DialogRow): AutomationsSearch {
  return { env: item.environmentId, project: item.projectId, automation: item.row.id };
}

function editorKey(search: AutomationsSearch): string | null {
  return search.mode
    ? JSON.stringify([search.env, search.project, search.automation, search.mode])
    : null;
}

/** An open editor. */
interface EditorSession {
  /** Keys the editor pane: a new session is a new editor. */
  readonly id: string;
  readonly source: ScheduleEditorSource;
  readonly origin: HTMLElement | null;
  readonly focus: "title" | "model";
  readonly fromDetail: boolean;
  /** The row being edited (dimmed list highlights it); null for a new schedule. */
  readonly rowKey: string | null;
  readonly projectKey: string;
}

function sessionIsNew(session: EditorSession): boolean {
  const source = session.source;
  if (source.kind === "new") return true;
  if (source.kind === "restore") return source.state.isNew;
  return !source.row.automation;
}

function sessionTitle(session: EditorSession): string {
  const source = session.source;
  if (source.kind === "new") return "";
  if (source.kind === "restore") return source.state.draft.title;
  return source.row.title;
}

/** A discarded draft, one click (or ⌘Z) away until the next edit starts. */
interface UndoEntry {
  readonly projectKey: string;
  readonly state: ScheduleEditorDraftState;
  readonly rowKey: string | null;
}

type CommandInput = Parameters<ProjectAutomationsCheckout["command"]>[0];

function AutomationsPageBody(
  props: AutomationsPageProps & {
    readonly snapshots: readonly SidebarProjectSnapshot[];
    readonly snapshot: SidebarProjectSnapshot;
  },
) {
  const t = useTranslation(automationsMessages);
  const {
    snapshots,
    snapshot,
    search,
    onSearchChange,
    editorComponent: Editor = ScheduleEditor,
  } = props;
  const navigate = useNavigate();
  const nowMs = useMinuteNow();
  const automations = useProjectAutomations(snapshot);
  const { checkouts, loading } = automations;
  const queues = useLapsedScheduleProposals(checkouts);
  const groups = useMemo(
    () => deriveDialogRows(checkouts, queues, nowMs),
    [checkouts, queues, nowMs],
  );
  const rows = useMemo(() => flattenDialogRows(groups), [groups]);
  const sections = useMemo(() => dialogListSections(groups), [groups]);
  const checkoutsByKey = useMemo(
    () => new Map(checkouts.map((checkout) => [checkout.key, checkout])),
    [checkouts],
  );
  const scheduleRowsByCheckout = useMemo(
    () => new Map(groups.map((group) => [group.checkout.key, group.scheduleRows])),
    [groups],
  );
  const devices = useMemo(
    () =>
      new Map(
        checkouts.map((checkout) => [
          checkout.key,
          { label: checkout.deviceLabel, environmentId: checkout.environmentId },
        ]),
      ),
    [checkouts],
  );
  const limit = dialogLimit(checkouts);
  /** Why nothing can be proposed here (a hosted reader's role on every device), or null. */
  const lockedReason =
    checkouts.length > 0 && checkouts.every((checkout) => checkout.disabledReason)
      ? checkouts[0]!.disabledReason
      : null;
  /** No device's schedules could be read: why, or null. */
  const unreadableReason =
    !loading && checkouts.length > 0 && limit.readableCheckoutKeys.length === 0
      ? (checkouts.find((checkout) => checkout.error)?.error ?? t("dialog.unreadable"))
      : null;
  /** Why "New schedule" is off besides the limit, or null. */
  const newOffReason = lockedReason ?? unreadableReason;

  // ── state ─────────────────────────────────────────────────────────
  const [selection, setSelection] = useState<Readonly<Record<string, string>>>({});
  const [editor, setEditor] = useState<EditorSession | null>(null);
  const [confirmEscape, setConfirmEscape] = useState(false);
  const [undo, setUndo] = useState<UndoEntry | null>(null);
  const [historyOpen, setHistoryOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [promptOpen, setPromptOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [runFocus, setRunFocus] = useState<Readonly<Record<string, string>>>({});

  /**
   * A just-saved schedule's row, before the device's next read lists it (a
   * new schedule has no row until its proposal is read back): it keeps the
   * selection and the landing until it arrives.
   */
  const [awaitedRow, setAwaitedRow] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const newButtonRef = useRef<HTMLButtonElement | null>(null);
  /** How the next detail pane arrives (set by the action that changes it). */
  const transitionRef = useRef<PaneTransition>("none");
  /** Rows settle in once they arrive after a project switch. */
  const listSettleRef = useRef(false);
  const editorStateRef = useRef<ScheduleEditorDraftState | null>(null);
  // An in-page action may also carry a restored draft or a particular focus
  // target. A URL opened directly needs only the live data.
  const pendingEditorRef = useRef<EditorSession | null>(null);
  /** Where focus goes once the editor has folded back. */
  const focusAfterRef = useRef<{ rowKey: string | null; isNew: boolean } | null>(null);
  const landingRef = useRef<{ rowKey: string; fromRect: DOMRectReadOnly } | null>(null);
  const focusedOnceRef = useRef(false);

  const requestedCheckout = checkouts.find(
    (checkout) => checkout.environmentId === search.env && checkout.projectId === search.project,
  );
  const outcome = resolveDialogRequest({
    request: {
      automationId: search.automation ?? null,
      mode: search.mode ?? "view",
      environmentId: requestedCheckout?.environmentId ?? null,
    },
    rows,
    loading: loading || (!!search.env && !requestedCheckout),
  });
  // Keep the first default choice stable when a run is decided or a new one
  // arrives. An explicit URL selection always wins once its device has loaded.
  const stored = selection[snapshot.projectKey] ?? null;
  const selectedKey =
    outcome.kind === "select" && requestedCheckout
      ? outcome.item.key
      : resolveDialogSelection(rows, stored);
  if (awaitedRow !== null && rows.some((item) => item.key === awaitedRow)) setAwaitedRow(null);
  if (!loading && selectedKey !== null && selectedKey !== stored && awaitedRow === null)
    setSelection({ ...selection, [snapshot.projectKey]: selectedKey });
  const selectedItem = rows.find((item) => item.key === selectedKey) ?? null;

  // The URL controls the pane. Capture one editor source per navigation so
  // live schedule updates never overwrite an in-progress draft.
  const sessionId = editorKey(search);
  useLayoutEffect(() => {
    if (sessionId === (editor?.id ?? null)) return;
    editorStateRef.current = null;
    setConfirmEscape(false);
    if (!sessionId) {
      setEditor(null);
      return;
    }
    const pending = pendingEditorRef.current;
    pendingEditorRef.current = null;
    if (pending?.id === sessionId) {
      setEditor(pending);
      return;
    }
    if (editor) setEditor(null);
    if (!requestedCheckout || requestedCheckout.disabledReason) return;
    const base = {
      id: sessionId,
      projectKey: snapshot.projectKey,
      origin: null,
      focus: "title" as const,
      fromDetail: false,
    };
    if (outcome.kind === "select" && outcome.edit) {
      setEditor({
        ...base,
        rowKey: outcome.item.key,
        source: { kind: "edit", checkoutKey: outcome.item.checkoutKey, row: outcome.item.row },
      });
    } else if (outcome.kind === "new") {
      const checkoutKey = newScheduleCheckout(limit, requestedCheckout.key);
      if (checkoutKey !== null)
        setEditor({ ...base, rowKey: null, source: { kind: "new", checkoutKey } });
    }
  }, [editor, sessionId, requestedCheckout, outcome, limit, snapshot.projectKey]);

  const hasDirtyDraft = useEvent(() => editorStateRef.current?.dirty === true);
  const blocker = useBlocker({
    disabled: !editor,
    shouldBlockFn: hasDirtyDraft,
    enableBeforeUnload: hasDirtyDraft,
    withResolver: true,
  });
  const confirm: ScheduleEditorConfirm =
    blocker.status === "blocked" ? "close" : confirmEscape ? "escape" : null;

  // ── actions ───────────────────────────────────────────────────────
  const select = useEvent((key: string, how: PaneTransition, focus = true) => {
    if (editor) return;
    setAwaitedRow(null);
    if (key !== selectedKey) {
      transitionRef.current = how;
      const item = rows.find((candidate) => candidate.key === key);
      if (item) onSearchChange(rowSearch(item));
    }
    const element = findRow(rootRef.current, key);
    if (focus) element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "nearest" });
  });

  const switchProject = useEvent((key: string) => {
    if (editor || key === snapshot.projectKey) return;
    setAwaitedRow(null);
    listSettleRef.current = true;
    transitionRef.current = "fade";
    const next = snapshots.find((item) => item.projectKey === key);
    if (next) onSearchChange({ env: next.environmentId, project: next.id });
  });

  const openEditor = useEvent(
    (
      source: ScheduleEditorSource,
      options: {
        readonly origin: HTMLElement | null;
        readonly focus?: "title" | "model";
        readonly rowKey: string | null;
        readonly fromDetail: boolean;
      },
    ) => {
      if (editor) return;
      if (source.kind === "new" && limit.allFull) return;
      const item = rows.find((candidate) => candidate.key === options.rowKey);
      const checkout = checkoutsByKey.get(
        source.kind === "restore" ? source.state.checkoutKey : (source.checkoutKey ?? ""),
      );
      if (!checkout) return;
      const next: AutomationsSearch = item
        ? { ...rowSearch(item), mode: "edit" }
        : { env: checkout.environmentId, project: checkout.projectId, mode: "new" };
      setAwaitedRow(null);
      transitionRef.current = "to-editor";
      setUndo(null);
      pendingEditorRef.current = {
        id: editorKey(next)!,
        source,
        ...options,
        focus: options.focus ?? "title",
        projectKey: snapshot.projectKey,
      };
      onSearchChange(next);
    },
  );

  const openNew = useEvent((origin: HTMLElement | null) => {
    if (limit.allFull || newOffReason) return;
    const checkoutKey = newScheduleCheckout(limit, null);
    // No device read yet (still loading): nothing to draft on.
    if (checkoutKey === null) return;
    openEditor({ kind: "new", checkoutKey }, { origin, rowKey: null, fromDetail: false });
  });

  const editRow = useEvent((item: DialogRow, focus: "title" | "model") => {
    if (item.row.state === "lapsed" || checkoutsByKey.get(item.checkoutKey)?.disabledReason) return;
    openEditor(
      { kind: "edit", checkoutKey: item.checkoutKey, row: item.row },
      { origin: null, focus, rowKey: item.key, fromDetail: item.key === selectedKey },
    );
  });

  /**
   * Back to the detail. A discarded dirty draft goes to the undo bar; a save
   * lands on its row (the plate folds into it and it takes focus).
   */
  const closeEditor = useEvent(
    (
      reason: "discard" | "unchanged" | "saved",
      landing?: {
        readonly rowKey: string;
        readonly fromRect: DOMRectReadOnly | null;
        readonly search: AutomationsSearch;
      },
    ) => {
      const session = editor;
      if (!session) return;
      const state = editorStateRef.current;
      if (reason === "discard" && state?.dirty)
        setUndo({ projectKey: session.projectKey, state, rowKey: session.rowKey });
      editorStateRef.current = null;
      transitionRef.current = "from-editor";
      setConfirmEscape(false);
      if (blocker.status === "blocked") {
        if (reason === "discard") {
          blocker.proceed();
          return;
        }
        blocker.reset();
      }
      onSearchChange(
        landing?.search ??
          (selectedItem
            ? rowSearch(selectedItem)
            : { env: snapshot.environmentId, project: snapshot.id }),
      );
      if (landing) {
        setSelection((current) => ({ ...current, [session.projectKey]: landing.rowKey }));
        if (!rows.some((item) => item.key === landing.rowKey)) setAwaitedRow(landing.rowKey);
        if (landing.fromRect)
          landingRef.current = { rowKey: landing.rowKey, fromRect: landing.fromRect };
      }
      focusAfterRef.current = {
        rowKey: landing?.rowKey ?? session.rowKey,
        isNew: sessionIsNew(session),
      };
    },
  );

  const restoreDraft = useEvent(() => {
    if (editor || !undo || undo.projectKey !== snapshot.projectKey) return;
    if (undo.rowKey && !rows.some((item) => item.key === undo.rowKey)) {
      setUndo(null);
      return;
    }
    openEditor(
      { kind: "restore", state: undo.state },
      { origin: newButtonRef.current, rowKey: undo.rowKey, fromDetail: false },
    );
  });

  const dismissUndo = useEvent(() => {
    setUndo(null);
    (findRow(rootRef.current, selectedKey) ?? newButtonRef.current)?.focus({
      preventScroll: true,
    });
  });

  const runCommand = useEvent(
    async (item: DialogRow, input: CommandInput, failure: string | null): Promise<boolean> => {
      const checkout = checkoutsByKey.get(item.checkoutKey);
      if (!checkout || checkout.busy || checkout.disabledReason) return false;
      const ok = await checkout.command(input);
      if (!ok && failure) toastManager.add({ type: "warning", title: failure });
      return ok;
    },
  );
  const watchApproval = useApprovalNotices(queues);
  const decide = useEvent(
    (
      item: DialogRow,
      proposalId: AgentControlProposalId | null,
      accept: boolean,
      kind: ApprovalKind,
    ) => {
      const checkout = checkoutsByKey.get(item.checkoutKey);
      if (!checkout || !proposalId || checkout.busy || checkout.disabledReason) return;
      if (accept) watchApproval(item.checkoutKey, proposalId, kind);
      void checkout.decide(proposalId, accept ? "accept" : "reject");
    },
  );
  const setEnabled = useEvent((item: DialogRow, enabled: boolean, failure: string) => {
    const automation = item.row.automation;
    if (!automation) return;
    void runCommand(
      item,
      {
        kind: "save",
        projectId: item.projectId,
        automationId: automation.automationId,
        expectedRevision: automation.revision,
        definition: definitionWithEnabled(automation, enabled, Date.now()),
      },
      failure,
    );
  });
  const cancelSchedule = useEvent((item: DialogRow, failure: string) => {
    const automation = item.row.automation;
    if (!automation) return;
    void runCommand(
      item,
      {
        kind: "cancel",
        projectId: item.projectId,
        automationId: automation.automationId,
        expectedRevision: automation.revision,
      },
      failure,
    );
  });
  const retry = useEvent((item: DialogRow, entry: AutomationCentreRun) => {
    const failure =
      scheduleRetryState(entry, scheduleRowsByCheckout.get(item.checkoutKey) ?? []).reason ??
      "Couldn't retry.";
    void runCommand(
      item,
      { kind: "retry", projectId: item.projectId, runId: entry.run.runId },
      failure,
    );
  });
  const setUnread = useEvent((item: DialogRow, entry: AutomationCentreRun, unread: boolean) => {
    void runCommand(
      item,
      {
        kind: "read",
        projectId: item.projectId,
        runId: entry.run.runId,
        expectedUpdatedAt: entry.run.updatedAt,
        unread,
      },
      null,
    );
  });

  // Members close over `useEvent`s, setters and refs only, so the compiler
  // keeps the object stable across renders (data changes included).
  const actions: ScheduleActions = {
    edit: editRow,
    pause: (item) => setEnabled(item, false, t("dialog.pauseFailed")),
    resume: (item) => setEnabled(item, true, t("dialog.resumeFailed")),
    cancel: (item) => cancelSchedule(item, t("dialog.cancelFailed")),
    approveRun: (item) => decide(item, item.row.dueRun?.proposalId ?? null, true, "run"),
    rejectRun: (item) => decide(item, item.row.dueRun?.proposalId ?? null, false, "run"),
    approveProposal: (item) => decide(item, item.row.proposal?.id ?? null, true, "change"),
    rejectProposal: (item) => decide(item, item.row.proposal?.id ?? null, false, "change"),
    repropose: (item, origin) => {
      const lapsed = item.row.lapsed;
      if (!lapsed) return;
      if (lapsed.kind === "create" || lapsed.kind === "edit") {
        openEditor(
          { kind: "repropose", checkoutKey: item.checkoutKey, row: item.row, proposal: lapsed },
          { origin, rowKey: item.key, fromDetail: true },
        );
        return;
      }
      const failure = t("dialog.proposeFailed");
      if (lapsed.kind === "cancel") cancelSchedule(item, failure);
      else setEnabled(item, lapsed.kind === "resume", failure);
    },
    dismissLapsed: (item) => {
      const lapsed = item.row.lapsed;
      if (!lapsed) return;
      transitionRef.current = "fade";
      dismissLapsedScheduleProposal(item.environmentId, lapsed.id);
    },
    retry,
    setUnread,
    openThread: (item, entry) => {
      const threadId = entry.threadIds[0];
      if (!threadId) return;
      if (entry.unread) setUnread(item, entry, false);
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(item.environmentId, threadId)),
      });
    },
    toggleHistory: (key) =>
      setHistoryOpen((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    togglePrompt: (key) =>
      setPromptOpen((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    focusRun: (key, runId) => setRunFocus((current) => ({ ...current, [key]: runId })),
  };

  // ── focus: return from the editor without trapping focus in the page ──
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const intent = focusAfterRef.current;
    if (intent && !editor) {
      const row = findRow(root, intent.rowKey);
      // The saved row is on its way: hold focus on the page until it lands.
      if (!row && intent.rowKey !== null && intent.rowKey === awaitedRow) {
        const active = document.activeElement;
        if (!active || active === document.body) root.focus({ preventScroll: true });
        return;
      }
      focusAfterRef.current = null;
      const target =
        row ??
        (intent.isNew
          ? (root.querySelector<HTMLElement>(EMPTY_NEW_SELECTOR) ?? newButtonRef.current)
          : null);
      target?.focus({ preventScroll: true });
      const landing = landingRef.current;
      landingRef.current = null;
      if (landing && row && landing.rowKey === intent.rowKey)
        landOnRow(root, row, landing.fromRect);
      return;
    }
    const active = document.activeElement;
    const lost = !active || active === document.body;
    const entering =
      !focusedOnceRef.current &&
      (active === root || active?.matches('a[aria-current="page"][href="/automations"]'));
    if (!lost && !entering) return;
    const target = defaultFocusTarget(root);
    if (target === active) return;
    target.focus({ preventScroll: true });
    if (target !== root) focusedOnceRef.current = true;
  });

  // ── keyboard: ↑↓ Home End on rows, ↵ to the actions, E, N, ⌘Z; history U ──
  const onKeyDown = useEvent((event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target;
    const root = event.currentTarget;
    // Keys typed inside a menu, picker or portal belong to it.
    if (!(target instanceof HTMLElement) || !root.contains(target)) return;
    if (target.closest('[role="menu"], [role="listbox"][data-picker]')) return;
    if (editor) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        if (blocker.status === "blocked") blocker.reset();
        else if (hasDirtyDraft() && !confirmEscape) setConfirmEscape(true);
        else closeEditor("discard");
      }
      return;
    }
    const typing = target.matches("input, textarea, select, [contenteditable='true']");
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "z" &&
      undo?.projectKey === snapshot.projectKey &&
      !typing
    ) {
      event.preventDefault();
      restoreDraft();
      return;
    }
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    const step = (index: number, length: number) =>
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? length - 1
          : Math.min(length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)));
    const row = target.closest<HTMLElement>(`[${SCHEDULE_ROW_ATTRIBUTE}]`);
    if (row && MOVE_KEYS.has(event.key)) {
      event.preventDefault();
      const all = Array.from(root.querySelectorAll<HTMLElement>(`[${SCHEDULE_ROW_ATTRIBUTE}]`));
      const next = all[step(all.indexOf(row), all.length)];
      const key = next?.getAttribute(SCHEDULE_ROW_ATTRIBUTE);
      if (key) select(key, "none");
      return;
    }
    if (row && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      root
        .querySelector<HTMLElement>(
          '.ad-pane:not(.is-leaving) .ad-dh-x button:not([aria-disabled="true"]):not([disabled])',
        )
        ?.focus();
      return;
    }
    const run = target.closest<HTMLElement>(".ad-run");
    if (run && target === run) {
      if (MOVE_KEYS.has(event.key)) {
        event.preventDefault();
        const list = run.closest(".ad-runs");
        const all = list ? Array.from(list.querySelectorAll<HTMLElement>(".ad-run")) : [];
        const next = all[step(all.indexOf(run), all.length)];
        const runId = next?.dataset.run;
        if (next && runId && selectedKey) {
          actions.focusRun(selectedKey, runId);
          next.focus();
        }
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        run.querySelector<HTMLElement>(".ad-run-a button")?.click();
        return;
      }
    }
    if (run && (event.key === "u" || event.key === "U")) {
      event.preventDefault();
      const entry = selectedItem?.row.history.find((x) => x.run.runId === run.dataset.run);
      if (selectedItem && entry) setUnread(selectedItem, entry, !entry.unread);
      return;
    }
    if (event.key === "n" || event.key === "N") {
      event.preventDefault();
      openNew(newButtonRef.current);
    } else if ((event.key === "e" || event.key === "E") && selectedItem) {
      if (selectedItem.row.state === "lapsed") return;
      event.preventDefault();
      editRow(selectedItem, "title");
    }
  });

  // ── panes: cross-fade (the old pane stays, inert, while it fades) ──
  const paneRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const how = transitionRef.current;
    transitionRef.current = "none";
    animatePaneIn(node, how);
    return () => retirePane(node, transitionRef.current);
  }, []);
  const takeListSettle = useCallback(() => {
    const settle = listSettleRef.current;
    listSettleRef.current = false;
    return settle;
  }, []);

  // ── editor callbacks ──
  const onEditorDirtyChange = useEvent((_dirty: boolean, state: ScheduleEditorDraftState) => {
    editorStateRef.current = state;
    setConfirmEscape(false);
    blocker.reset?.();
  });
  const onEditorSaved = useEvent((result: ScheduleEditorSavedResult) => {
    const checkout = checkoutsByKey.get(result.checkoutKey);
    if (!checkout) {
      closeEditor("saved");
      return;
    }
    closeEditor("saved", {
      rowKey: dialogRowKey(checkout.environmentId, result.automationId),
      fromRect: result.fromRect,
      search: {
        env: checkout.environmentId,
        project: checkout.projectId,
        automation: result.automationId,
      },
    });
  });
  const onEditorClose = useEvent((reason: "discard" | "unchanged") => closeEditor(reason));
  const onKeepEditing = useEvent(() => {
    setConfirmEscape(false);
    blocker.reset?.();
  });

  // ── what shows ──
  const empty = rows.length === 0;
  const queue = dialogQueueLine(rows, editor ? null : selectedKey);
  const showUndo = !!undo && undo.projectKey === snapshot.projectKey && !editor;
  const unavailable = empty ? unreadableReason : null;
  const unreachable = empty
    ? []
    : checkouts.filter((checkout) => !checkout.snapshot && checkout.error);
  const primary = snapshot.memberProjects[0] ?? snapshot;
  const selectedCheckout = selectedItem ? checkoutsByKey.get(selectedItem.checkoutKey) : undefined;

  let pane;
  if (editor) {
    const isNew = sessionIsNew(editor);
    pane = (
      <div
        key={`editor:${editor.id}`}
        ref={paneRef}
        className="ad-pane ad-pane-editor"
        role="region"
        aria-label={
          isNew ? t("empty.newSchedule") : t("dialog.editTitle", { title: sessionTitle(editor) })
        }
      >
        <Editor
          source={editor.source}
          project={snapshot}
          checkouts={checkouts}
          nowMs={nowMs}
          focus={editor.focus}
          fromDetail={editor.fromDetail}
          origin={editor.origin}
          confirm={confirm}
          onKeepEditing={onKeepEditing}
          onDirtyChange={onEditorDirtyChange}
          onSaved={onEditorSaved}
          onClose={onEditorClose}
        />
      </div>
    );
  } else if (selectedItem && selectedCheckout) {
    pane = (
      <div key={selectedItem.key} ref={paneRef} className="ad-pane ad-pane-detail">
        <ScheduleDetail
          item={selectedItem}
          checkout={selectedCheckout}
          scheduleRows={scheduleRowsByCheckout.get(selectedItem.checkoutKey) ?? []}
          projectName={snapshot.displayName}
          nowMs={nowMs}
          historyOpen={historyOpen.has(selectedItem.key)}
          promptOpen={promptOpen.has(selectedItem.key)}
          focusRunId={runFocus[selectedItem.key] ?? null}
          actions={actions}
        />
      </div>
    );
  } else {
    pane = (
      <div key="empty" ref={paneRef} className="ad-pane ad-pane-empty">
        {loading && empty ? (
          <div className="ad-empty" role="status">
            <p>{t("summary.loading")}</p>
          </div>
        ) : unavailable ? (
          <UnavailableState message={unavailable} />
        ) : (
          <EmptyProjectState
            projectName={snapshot.displayName}
            path={displayProjectPath(primary.cwd)}
            newOff={limit.allFull}
            newOffReason={newOffReason}
            withoutProject={isChatsAutomationSnapshot(snapshot)}
            onNew={(origin) => openNew(origin)}
          />
        )}
      </div>
    );
  }

  return (
    // The root takes focus only while nothing inside it can (data still loading).
    <div ref={rootRef} className="ad-root" tabIndex={-1} onKeyDown={onKeyDown}>
      {automations.sources}
      <AutomationsPageHeader
        project={snapshot}
        projects={snapshots}
        currentCounts={liveProjectCounts(rows)}
        editing={editor !== null}
        limit={limit}
        lockedReason={newOffReason}
        multiDevice={checkouts.length > 1}
        queue={queue}
        newButtonRef={newButtonRef}
        onSwitchProject={switchProject}
        onNew={(origin) => openNew(origin)}
        onShowRow={(key) => select(key, "fade")}
      />
      <div
        className="ad-body"
        data-empty={empty ? "" : undefined}
        data-editing={editor ? "" : undefined}
      >
        <div className="ad-list" inert={editor !== null}>
          <ScheduleList
            key={snapshot.projectKey}
            projectName={snapshot.displayName}
            sections={sections}
            devices={devices}
            selectedKey={selectedKey}
            editingKey={editor?.rowKey ?? null}
            nowMs={nowMs}
            takeSettle={takeListSettle}
            onSelect={(key) => select(key, "fade")}
          />
          {unreachable.map((checkout) => (
            <p key={checkout.key} className="ad-list-note">
              {checkout.deviceLabel}: {checkout.error}
            </p>
          ))}
        </div>
        <div className="ad-detail" data-undo={showUndo ? "" : undefined}>
          {pane}
          {showUndo ? <UndoBar onRestore={restoreDraft} onDismiss={dismissUndo} /> : null}
        </div>
      </div>
    </div>
  );
}
