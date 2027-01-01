// FILE: ComposerSendControls.tsx
// Purpose: The right end of the composer's bottom row: the one round button that sends, stops,
//          implements or refines, and while a turn runs what Enter and its alternate do with what
//          was typed. The frozen phone tier keeps ComposerPrimaryActions.
// Layer: Composer
// Exports: ComposerSendControls, ComposerFollowUps

import { ArrowUpIcon, ChevronDownIcon } from "lucide-react";
import { memo, type ReactNode } from "react";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

interface FollowUp {
  readonly label: string;
  readonly title: string;
  readonly shortcut: string;
}

/** What a message does to the running turn: Enter's way first, then the other one if there is one. */
export interface ComposerFollowUps {
  readonly primary: FollowUp;
  readonly alternate: FollowUp | null;
  readonly onAlternate: () => void;
}

export interface ComposerSendControlsProps {
  readonly isRunning: boolean;
  readonly hasSendableContent: boolean;
  /** Null while no turn runs that takes a follow-up. */
  readonly followUps: ComposerFollowUps | null;
  /** What was typed answers something the deck asks. */
  readonly answers: "text" | "approval" | null;
  readonly showPlanFollowUpPrompt: boolean;
  readonly promptHasText: boolean;
  readonly isSendBusy: boolean;
  readonly isConnecting: boolean;
  readonly isEnvironmentUnavailable: boolean;
  readonly isPreparingWorktree: boolean;
  /** Reason the send action is held back (e.g. an attachment still uploading). */
  readonly sendDisabledReason?: string | null | undefined;
  /** Set while a send waits in the queue for the environment; says when it goes out. */
  readonly sendsQueueUntilReady?: string | null | undefined;
  /** Why actions that must reach the node at once (stop, plan follow-ups) are unavailable. */
  readonly mutationUnavailableReason?: string | null | undefined;
  /**
   * The microphone: idle, it gives its place to the follow-ups. It stays mounted, since it also
   * ends a recording on Escape and says what went wrong with one.
   */
  readonly mic: ReactNode;
  readonly meter: ReactNode;
  readonly onInterrupt: () => void;
  readonly onImplementPlanInNewThread: () => void;
}

type Go = "send" | "stop" | "implement" | "refine";

const StopSquare = ({ size }: { readonly size: number }) => (
  <span
    aria-hidden
    className="block rounded-[3px] bg-current"
    style={{ width: size, height: size }}
  />
);

const Busy = () => (
  // The wrapper spins, not the icon: an SVG cannot rotate on the compositor.
  <span aria-hidden className="flex animate-spin">
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
      <circle
        cx="7"
        cy="7"
        r="5.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeDasharray="20 12"
      />
    </svg>
  </span>
);

export const ComposerSendControls = memo(function ComposerSendControls(
  props: ComposerSendControlsProps,
) {
  const { isRunning, answers, followUps, isSendBusy, isConnecting } = props;
  const hasContent = props.hasSendableContent;
  const unavailable = props.mutationUnavailableReason ?? null;
  // A worktree's setup also counts as running, but takes no follow-up: it can only be stopped.
  const writes = isRunning && followUps !== null && hasContent;
  const go: Go =
    !isRunning && props.showPlanFollowUpPrompt && answers === null
      ? props.promptHasText
        ? "refine"
        : "implement"
      : isRunning && !writes && answers === null
        ? "stop"
        : "send";
  const busy = isConnecting || (isSendBusy && !isRunning);
  const disabled =
    go === "stop"
      ? unavailable !== null
      : go === "send"
        ? busy || props.isEnvironmentUnavailable || !hasContent
        : isSendBusy || isConnecting || props.isEnvironmentUnavailable || unavailable !== null;
  const label = props.isEnvironmentUnavailable
    ? "Environment disconnected"
    : go === "stop"
      ? "Stop generation"
      : go === "implement"
        ? "Implement"
        : go === "refine"
          ? "Refine"
          : answers === "approval"
            ? "Decline and redirect"
            : answers === "text"
              ? "Send answer"
              : isConnecting
                ? "Connecting"
                : props.isPreparingWorktree
                  ? "Preparing worktree"
                  : busy
                    ? "Sending"
                    : writes
                      ? `${followUps.primary.label} message`
                      : "Send message";
  return (
    <>
      {writes && answers === null ? (
        <span className="composer-follow-ups">
          <button type="submit" data-first disabled={disabled} title={followUps.primary.title}>
            {followUps.primary.label}
            <kbd>{followUps.primary.shortcut}</kbd>
          </button>
          {followUps.alternate ? (
            <button
              type="button"
              disabled={disabled}
              title={followUps.alternate.title}
              onClick={followUps.onAlternate}
            >
              {followUps.alternate.label}
              <kbd>{followUps.alternate.shortcut}</kbd>
            </button>
          ) : null}
        </span>
      ) : null}
      {isRunning && go !== "stop" ? (
        <button
          type="button"
          className="composer-tool"
          aria-label="Stop generation"
          title={unavailable ?? "Stop"}
          disabled={unavailable !== null}
          onClick={props.onInterrupt}
        >
          <StopSquare size={10} />
        </button>
      ) : null}
      <span className="composer-mic" data-away={writes || undefined}>
        {props.mic}
      </span>
      {props.meter}
      {go === "implement" ? (
        <Menu>
          <MenuTrigger
            render={
              <button
                type="button"
                className="composer-tool"
                aria-label="Implementation actions"
                disabled={disabled}
              />
            }
          >
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end" side="top">
            <MenuItem disabled={disabled} onClick={props.onImplementPlanInNewThread}>
              Implement in a new thread
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}
      <button
        // One button through every state, so the keyboard keeps its place and it grows in place.
        type={go === "stop" ? "button" : "submit"}
        className="composer-go"
        data-go={go}
        disabled={disabled}
        aria-label={label}
        title={
          (go === "send"
            ? (props.sendDisabledReason ?? props.sendsQueueUntilReady)
            : (unavailable ?? undefined)) ?? undefined
        }
        onClick={go === "stop" ? props.onInterrupt : undefined}
      >
        <span key={busy ? "busy" : go} className="composer-go-mark">
          {busy ? (
            <Busy />
          ) : go === "stop" ? (
            <StopSquare size={11} />
          ) : go === "send" ? (
            <ArrowUpIcon aria-hidden />
          ) : go === "implement" ? (
            "Implement"
          ) : (
            "Refine"
          )}
        </span>
      </button>
    </>
  );
});
