// The Crown and notes styles load with the overview chunk, not the boot stylesheet.
import "../overview.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";

import { usePaneFocus } from "../../chat/PaneFocus";
import { useEvent } from "../../../hooks/useEvent";
import { useReducedMotionEffective } from "../../../hooks/useAppearancePreference";
import type { NotesPaneView } from "../notes/noteView";
import { CrownAlert } from "./CrownAlert";
import { buildCrownSnapshot } from "./crownAlerts.logic";
import { CrownCard } from "./CrownCard";
import { CrownFace } from "./CrownFace";
import { CrownFlyout } from "./CrownFlyout";
import type { CrownMode } from "./crownGeometry.logic";
import { CrownIsland } from "./CrownIsland";
import { CROWN_GEOMETRY_STYLE } from "./crownLayout";
import {
  buildCrownRailSummary,
  crownHasPlan,
  resolveCrownFaceLogo,
  resolveCrownHeadline,
} from "./crownModel.logic";
import { CrownPreviewDock } from "./CrownPreviewDock";
import { CrownRailNav } from "./CrownRailNav";
import {
  crownRailKeyForSection,
  crownSectionForRailKey,
  visibleCrownRailItems,
  type CrownRailKey,
  type CrownSection,
} from "./crownSections";
import type { CrownOverviewProps } from "./crownTypes";
import { ISLAND_DARK_TOKEN_STYLE } from "./islandTheme";
import { useCrownAlerts } from "./useCrownAlerts";
import { useCrownFlyout } from "./useCrownFlyout";
import { useCrownGeometry } from "./useCrownGeometry";

/** The folded card keeps its detail through the layer fade-out (.55s), then drops it. */
const CARD_CONTENT_LINGER_MS = 600;

const ROOT_STYLE = { ...ISLAND_DARK_TOKEN_STYLE, ...CROWN_GEOMETRY_STYLE };

const POPUP_SELECTOR = '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]';
/**
 * The trigger of an open popup. Base UI moves focus into a popup one animation
 * frame after it opens, so an Escape pressed in that frame still lands in the card.
 */
const OPEN_POPUP_TRIGGER_SELECTOR =
  '[aria-expanded="true"][aria-haspopup]:not([aria-haspopup="false"])';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest("input, textarea, select") !== null;
}

/** Focus can go back to an element that is still mounted and no longer inert. */
function canFocus(element: HTMLElement | null): element is HTMLElement {
  return element !== null && element.isConnected && element.closest("[inert]") === null;
}

/** Focus was dropped to the document, e.g. by its element turning inert. */
function isFocusDropped(): boolean {
  return document.activeElement === null || document.activeElement === document.body;
}

/**
 * The Crown overview (prototype "Crown", output/overview-concepts/rail-island.html in git history):
 * a 48px island-material icon rail headed by a round island. The island shows
 * the most urgent state, morphs into queued alerts that glow in their tone,
 * and expands into a card that swallows the rail as its spine. Hovering an
 * icon grows a preview flyout out of it.
 *
 * Self-contained presenter: everything is derived from the overview props.
 * It mounts inside a positioned slot whose box bounds the card and flyout;
 * `open` drives the enter / exit transition while the parent delays unmount.
 */
export function CrownOverview(props: CrownOverviewProps & { readonly open?: boolean }) {
  const { open = true, isGitRepo, chat, ship } = props;
  // The Servers section exists only while the thread has servers running.
  const servers = props.servers && props.servers.servers.length > 0 ? props.servers : undefined;
  const notes = props.notes?.available ? props.notes : undefined;
  const reducedMotion = useReducedMotionEffective();
  const paneFocused = usePaneFocus();

  const [cardOpen, setCardOpen] = useState(false);
  const [cardContentMounted, setCardContentMounted] = useState(false);
  const [selected, setSelected] = useState<CrownSection | null>(null);

  const summary = buildCrownRailSummary(props, {
    isGitRepo,
    notesFilled: notes?.filled === true,
    ship,
    serverCount: servers?.servers.length ?? 0,
  });
  const headline = resolveCrownHeadline(summary, props);
  const items = visibleCrownRailItems({
    isGitRepo,
    notesAvailable: notes !== undefined,
    chatAvailable: chat !== undefined,
    hasPlan: crownHasPlan(props),
    hasServers: servers !== undefined,
  });
  /** The card only opens on sections the rail shows. */
  const isShown = (section: CrownSection) => items.some((item) => item.section === section);
  const faceLogo = resolveCrownFaceLogo({ project: props.project, isChat: props.isChat === true });
  const refName = props.changes?.refName ?? null;

  const [alertFocused, setAlertFocused] = useState(false);
  const alerts = useCrownAlerts({
    snapshot: buildCrownSnapshot({
      scopeKey: props.scopeKey,
      layout: props,
      readiness: props.readiness,
      latestTurn: props.latestTurn,
      turnSettled: props.turnSettled,
      agentRunning: props.agentRunning,
      notes,
    }),
    cardOpen,
    userGitActionActive: props.userGitActionActive,
    paused: alertFocused,
    gitNotice: props.gitNotice,
  });
  // The alert layer keeps its last alert through the fold-back (adjusted during render).
  const [shownAlert, setShownAlert] = useState(alerts.current);
  if (alerts.current && alerts.current !== shownAlert) setShownAlert(alerts.current);

  const mode: CrownMode = cardOpen ? "card" : alerts.current ? "alert" : "dot";
  // The headline can name a section the rail hides (no plan yet); the card then opens the first one.
  const headlineSection = isShown(headline.section)
    ? headline.section
    : (items[0]?.section ?? headline.section);
  // A section that went away (Notes turning off, a chat becoming a project) falls back.
  const selectedSection = selected !== null && isShown(selected) ? selected : null;
  const cardSection: CrownSection = selectedSection ?? headlineSection;
  const flyout = useCrownFlyout({ enabled: mode !== "card" });

  // A field focused in the Notes or Ship preview (the notes composer, the
  // commit message) holds the flyout: leaving it or hovering another icon
  // would drop the draft. Focus leaving lets it close.
  const [flyoutEditingRaw, setFlyoutEditing] = useState(false);
  const flyoutEditing =
    flyoutEditingRaw && (flyout.openKey === "notes" || flyout.openKey === "ship");
  const pointerInFlyoutRef = useRef(false);
  const onRailPointerOver = (key: CrownRailKey, el: HTMLElement) => {
    if (flyoutEditing && key !== flyout.openKey) return;
    flyout.onRailPointerOver(key, el);
  };
  const onRailPointerLeave = () => {
    if (!flyoutEditing) flyout.onRailPointerLeave();
  };
  const onFlyoutPointerEnter = () => {
    pointerInFlyoutRef.current = true;
    flyout.onFlyoutPointerEnter();
  };
  const onFlyoutPointerLeave = () => {
    pointerInFlyoutRef.current = false;
    if (!flyoutEditing) flyout.onFlyoutPointerLeave();
  };
  const onFlyoutEditingChange = (editing: boolean) => {
    setFlyoutEditing(editing);
    if (!editing && !pointerInFlyoutRef.current && flyout.openKey !== null) {
      flyout.onFlyoutPointerLeave();
    }
  };

  // Opening the Notes section (card or preview) re-reads the project's notes.
  const notesShown =
    notes !== undefined && ((cardOpen && cardSection === "notes") || flyout.openKey === "notes");
  const refreshNotes = useEvent(() => props.notes?.refresh());
  useEffect(() => {
    if (notesShown) refreshNotes();
  }, [notesShown, refreshNotes]);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const boundsRef = useRef<HTMLElement | null>(null);
  const islandRef = useRef<HTMLDivElement>(null);
  const alertLayerRef = useRef<HTMLDivElement>(null);
  const cardMainRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const faceRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const setRoot = useCallback((element: HTMLDivElement | null) => {
    rootRef.current = element;
    // The slot the crown mounts in bounds the card and the flyout.
    boundsRef.current = element?.parentElement ?? null;
  }, []);
  // Backstop: an alert leaving while its View button has focus hands focus to
  // the face before the layer turns inert. Declared before the geometry
  // effect, whose measuring could let the browser drop the focus first.
  const previousModeRef = useRef(mode);
  useLayoutEffect(() => {
    const leftAlert = previousModeRef.current === "alert" && mode !== "alert";
    previousModeRef.current = mode;
    if (leftAlert && alertLayerRef.current?.contains(document.activeElement)) {
      faceRef.current?.focus({ preventScroll: true });
    }
  }, [mode]);
  useCrownGeometry({ islandRef, alertLayerRef, cardMainRef, railRef, boundsRef, mode });

  // Focus: into the card when opened from the keyboard, back to the trigger on collapse.
  const triggerRef = useRef<HTMLElement | null>(null);
  const focusCardOnOpenRef = useRef(false);
  const restoreFocusRef = useRef(false);

  const openCard = (
    requested: CrownSection,
    trigger: HTMLElement | null,
    viaKeyboard: boolean,
    notesView: NotesPaneView | null = null,
  ) => {
    // An alert about a section the rail hides opens the headline's section:
    // "Turn finished" points at Changes, which a chat or a folder without Git has none of.
    const section = isShown(requested) ? requested : headlineSection;
    flyout.close();
    triggerRef.current = trigger;
    // The Notes pane focuses its own editor when the card opens on it.
    focusCardOnOpenRef.current =
      viaKeyboard &&
      !(section === "notes" && notes?.editDisabledReasonFor(notesView ?? notes.view) === null);
    // An "edited elsewhere" alert opens the document it is about.
    if (section === "notes" && notesView !== null) notes?.setView(notesView);
    setSelected(section);
    setCardContentMounted(true);
    setCardOpen(true);
  };

  const collapse = useEvent((restoreFocus: boolean) => {
    if (!cardOpen) return;
    // A rail button clicked to open the card dropped its focus when the rail
    // turned inert; outside presses collapse without restoring, so a dropped
    // focus here was the crown's.
    restoreFocusRef.current =
      restoreFocus &&
      (rootRef.current?.contains(document.activeElement) === true || isFocusDropped());
    setCardOpen(false);
  });

  useEffect(() => {
    if (cardOpen) {
      if (!focusCardOnOpenRef.current) return;
      focusCardOnOpenRef.current = false;
      closeButtonRef.current?.focus({ preventScroll: true });
      return;
    }
    if (!restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    const target = canFocus(triggerRef.current) ? triggerRef.current : faceRef.current;
    target?.focus({ preventScroll: true });
  }, [cardOpen]);

  useEffect(() => {
    if (cardOpen) return;
    const timer = setTimeout(
      () => setCardContentMounted(false),
      reducedMotion ? 0 : CARD_CONTENT_LINGER_MS,
    );
    return () => clearTimeout(timer);
  }, [cardOpen, reducedMotion]);

  // Esc folds everything back (prototype `Crown.escape`): flyout, alerts and card.
  const handleEscape = useEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (isEditableTarget(event.target)) return;
    // A menu or dialog (often portaled out of the card) owns its own Escape,
    // also before it has taken focus from the card.
    if (event.target instanceof Element && event.target.closest(POPUP_SELECTOR)) return;
    if (rootRef.current?.querySelector(OPEN_POPUP_TRIGGER_SELECTOR)) return;
    flyout.close();
    if (alertLayerRef.current?.contains(document.activeElement)) {
      faceRef.current?.focus({ preventScroll: true });
    }
    alerts.clear();
    collapse(true);
  });
  // Only the focused pane's crown answers Escape (each split pane mounts one).
  const escapeArmed = paneFocused && (mode !== "dot" || flyout.openKey !== null);
  useEffect(() => {
    if (!escapeArmed) return;
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [escapeArmed, handleEscape]);

  // Outside press collapses the card. Presses in popups portaled from the card
  // still bubble through the React tree, so the root's capture handler marks
  // them as inside before the document listener sees the native event.
  const insidePressRef = useRef<Event | null>(null);
  useEffect(() => {
    if (!cardOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (insidePressRef.current === event) return;
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      // A dialog the card opened without portaling from it ("Turn into project…")
      // keeps the card behind it, so closing the dialog returns to its button.
      if (event.target instanceof Element && event.target.closest(POPUP_SELECTOR)) return;
      collapse(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [cardOpen, collapse]);

  const onFaceClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (cardOpen) {
      triggerRef.current = event.currentTarget;
      collapse(true);
      return;
    }
    if (mode === "alert" && shownAlert) {
      openCard(
        shownAlert.section,
        event.currentTarget,
        event.detail === 0,
        shownAlert.notesView ?? null,
      );
      return;
    }
    openCard(headlineSection, event.currentTarget, event.detail === 0);
  };

  // A git action starting folds an open card, so its live progress shows in the island.
  const liveGitNoticeId = props.gitNotice?.status === "running" ? props.gitNotice.id : null;
  useEffect(() => {
    if (liveGitNoticeId !== null) collapse(true);
  }, [liveGitNoticeId, collapse]);

  const onAlertAction = () => {
    const alert = shownAlert;
    if (!alert?.action) return;
    // A running git action's Stop acts in place: its alert stays until the result replaces it.
    if (!alert.live) alerts.clear();
    alert.action.onClick();
  };

  const onAlertOpen = (event: MouseEvent<HTMLElement>) => {
    if (!shownAlert) return;
    openCard(shownAlert.section, faceRef.current, event.detail === 0, shownAlert.notesView ?? null);
  };

  const onRailClick = (key: CrownRailKey, button: HTMLElement, event: MouseEvent) => {
    // The rail's Ship button ships in one click; with nothing to ship it opens the branch card.
    if (key === "ship" && ship && (ship.steps.length > 0 || ship.phase !== "idle")) {
      ship.ship();
      return;
    }
    openCard(crownSectionForRailKey(key), button, event.detail === 0);
  };

  const onSpineClick = (key: CrownRailKey) => {
    const section = crownSectionForRailKey(key);
    if (!isShown(section)) return;
    setSelected(section);
  };

  return (
    <div
      ref={setRoot}
      className="dark crown-root pointer-events-auto absolute right-3 z-30 w-12"
      data-slot="crown-overview"
      data-state={open ? "open" : "closed"}
      data-mode={mode}
      data-motion={reducedMotion ? "reduced" : undefined}
      inert={!open || undefined}
      style={ROOT_STYLE}
      onPointerDownCapture={(event) => {
        insidePressRef.current = event.nativeEvent;
      }}
    >
      <CrownIsland ref={islandRef} mode={mode} tone={shownAlert?.tone ?? null}>
        <CrownFace
          ref={faceRef}
          logo={faceLogo}
          headline={headline}
          queuedCount={alerts.queuedCount}
          expanded={cardOpen}
          reducedMotion={reducedMotion}
          onClick={onFaceClick}
        />
        <CrownAlert
          ref={alertLayerRef}
          alert={shownAlert}
          fallbackSub={refName ?? ""}
          visible={mode === "alert"}
          reducedMotion={reducedMotion}
          onOpen={onAlertOpen}
          onAction={onAlertAction}
          onFocusWithinChange={setAlertFocused}
        />
        <CrownCard
          mainRef={cardMainRef}
          closeButtonRef={closeButtonRef}
          section={cardSection}
          visible={mode === "card"}
          contentMounted={cardContentMounted}
          layout={props}
          isGitRepo={isGitRepo}
          agentRunning={props.agentRunning}
          branchName={refName}
          notes={notes}
          chat={chat}
          servers={servers}
          onCollapse={() => collapse(true)}
          spine={
            <CrownRailNav
              variant="spine"
              items={items}
              summary={summary}
              pings={alerts.pings}
              activeKey={crownRailKeyForSection(cardSection)}
              onItemClick={onSpineClick}
            />
          }
        />
      </CrownIsland>
      <CrownRailNav
        ref={railRef}
        variant="rail"
        items={items}
        summary={summary}
        pings={alerts.pings}
        activeKey={flyout.openKey}
        inert={mode === "card"}
        onItemClick={onRailClick}
        onItemPointerOver={onRailPointerOver}
        onPointerLeave={onRailPointerLeave}
      />
      <CrownFlyout
        openKey={flyout.openKey}
        anchorEl={flyout.anchorEl}
        rootRef={rootRef}
        railRef={railRef}
        layout={props}
        isGitRepo={isGitRepo}
        reducedMotion={reducedMotion}
        notes={notes}
        chat={chat}
        ship={ship}
        servers={servers}
        onPointerEnter={onFlyoutPointerEnter}
        onPointerLeave={onFlyoutPointerLeave}
        onEditingChange={onFlyoutEditingChange}
      />
      {props.preview ? <CrownPreviewDock>{props.preview}</CrownPreviewDock> : null}
      <span className="sr-only" role="status">
        {alerts.current?.title ?? ""}
      </span>
    </div>
  );
}
