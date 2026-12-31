/**
 * The detail column's quieter panes: an empty project, a project whose
 * devices can't be read, and the bar that keeps a discarded draft one click
 * (or ⌘Z) away until the next edit starts.
 */
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import { CalendarClockIcon, CircleAlertIcon, PlusIcon, XIcon } from "lucide-react";
import { useCallback } from "react";

import { useTranslation } from "../../../i18n";
import { isMacPlatform } from "../../../lib/utils";
import { ScheduleButton } from "./scheduleControls";
import { PANE_EASE, paneMotionOn } from "./paneMotion";

/** The empty state's "New schedule": default focus, and where a new draft folds back. */
export const EMPTY_NEW_SELECTOR = '.ad-empty [data-act="new"]';

export function EmptyProjectState(props: {
  readonly projectName: string;
  /** The checkout path a schedule runs in ("~/Code/ryco"). */
  readonly path: string | null;
  readonly newOff: boolean;
  readonly newOffReason: string | null;
  /** The "No project" entry: runs start or continue chats without a project. */
  readonly withoutProject?: boolean;
  readonly onNew: (origin: HTMLElement) => void;
}) {
  const t = useTranslation(automationsMessages);
  return (
    <div className="ad-empty">
      <span className="ad-empty-ic" aria-hidden="true">
        <CalendarClockIcon />
      </span>
      {props.withoutProject ? (
        <>
          <h2>{t("empty.withoutProjectTitle")}</h2>
          <p>{t("empty.withoutProjectBody")}</p>
        </>
      ) : (
        <>
          <h2>{t("empty.title", { project: props.projectName })}</h2>
          <p>
            {t.rich("empty.body", {
              path: (
                <span key="path" className="ad-path">
                  {props.path ?? t("empty.thisCheckout")}
                </span>
              ),
            })}
          </p>
        </>
      )}
      <ScheduleButton
        tone="primary"
        off={props.newOff}
        offReason={props.newOffReason}
        ariaKeyShortcuts="N"
        dataAct="new"
        onAction={(event) => props.onNew(event.currentTarget)}
      >
        <PlusIcon />
        {t("empty.newSchedule")}
      </ScheduleButton>
    </div>
  );
}

/** No device of the project could be read. */
export function UnavailableState(props: { readonly message: string }) {
  const t = useTranslation(automationsMessages);
  return (
    <div className="ad-empty" role="status">
      <span className="ad-empty-ic" aria-hidden="true">
        <CircleAlertIcon />
      </span>
      <h2>{t("empty.unavailable")}</h2>
      <p>{props.message}</p>
    </div>
  );
}

/** After a discard: recovery stays inside the page, reachable by Tab (and ⌘Z). */
export function UndoBar(props: { readonly onRestore: () => void; readonly onDismiss: () => void }) {
  const t = useTranslation(automationsMessages);
  const enter = useCallback((node: HTMLDivElement | null) => {
    if (!node || !paneMotionOn()) return;
    node.animate(
      [
        { opacity: 0, translate: "0 6px" },
        { opacity: 1, translate: "0 0" },
      ],
      { duration: 220, easing: PANE_EASE },
    );
  }, []);
  const mac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
  return (
    <div ref={enter} className="ad-undo" role="status">
      <span>{t("undo.discarded")}</span>
      <button
        type="button"
        className="ad-link"
        data-act="restore"
        aria-keyshortcuts="Meta+Z Control+Z"
        onClick={props.onRestore}
      >
        {t("undo.restore")}
      </button>
      {/* oxlint-disable-next-line ryco/no-untranslated-text -- keyboard glyphs */}
      <kbd aria-hidden="true">{mac ? "⌘Z" : "Ctrl Z"}</kbd>
      <span className="ad-sp" />
      <ScheduleButton
        tone="quiet"
        size="xs"
        icon
        ariaLabel={t("undo.dismiss")}
        dataAct="undo-dismiss"
        onAction={props.onDismiss}
      >
        <XIcon />
      </ScheduleButton>
    </div>
  );
}
