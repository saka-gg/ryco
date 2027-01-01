// FILE: usePendingQuestion.ts
// Purpose: What answering an agent's question takes wherever it shows: its progress, choosing an
//          option (a single choice moves on by itself), and the number keys that choose one.
// Layer: Web chat hook
// Exports: usePendingQuestion, useSelectOption, PendingQuestionControls, pendingQuestionKey,
//          isPendingQuestionResponding

import type { ApprovalRequestId, UserInputQuestion } from "@ryco/contracts";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";

import { type PendingUserInput } from "../../session-logic";
import {
  derivePendingUserInputProgress,
  type PendingUserInputDraftAnswer,
} from "../../pendingUserInput";
import { shouldIgnoreGlobalNavigationShortcut } from "../../keybindings";
import { usePaneEffect } from "./PaneFocus";

export interface PendingQuestionControls {
  readonly prompt: PendingUserInput;
  /** An answer is on its way, or may have arrived: nothing can be chosen. */
  readonly isResponding: boolean;
  readonly answers: Record<string, PendingUserInputDraftAnswer>;
  readonly questionIndex: number;
  readonly onToggleOption: (questionId: string, optionLabel: string) => void;
  readonly onAdvance: () => void;
}

/** A choice stands this long before its question moves on. */
const AUTO_ADVANCE_MS = 200;

/** One request; whatever shows it starts over with the next. */
export function pendingQuestionKey(prompt: PendingUserInput): string {
  return prompt.userInputIdentity?.requestEventId ?? prompt.requestId;
}

export function isPendingQuestionResponding(
  prompt: PendingUserInput,
  respondingRequestIds: ReadonlyArray<ApprovalRequestId>,
): boolean {
  return (
    respondingRequestIds.includes(prompt.requestId) ||
    prompt.responseState === "submitting" ||
    prompt.responseState === "uncertain"
  );
}

/** Whether these controls still ask this question of this request, and take an answer to it. */
function asksQuestion(
  controls: PendingQuestionControls | null,
  requestKey: string | null,
  questionId: string,
): controls is PendingQuestionControls {
  return (
    controls !== null &&
    !controls.isResponding &&
    pendingQuestionKey(controls.prompt) === requestKey &&
    controls.prompt.questions[controls.questionIndex]?.id === questionId
  );
}

/**
 * Chooses an option; a single choice is seen, and then its question moves on. A choice held on to
 * (an open image viewer) does nothing once its question is no longer the one asked.
 */
export function useSelectOption(
  controls: PendingQuestionControls | null,
  advanceAfterMs = AUTO_ADVANCE_MS,
): (question: UserInputQuestion, optionLabel: string) => void {
  const requestKey = controls ? pendingQuestionKey(controls.prompt) : null;
  const autoAdvanceTimerRef = useRef<number | null>(null);
  // Advancing reads the answers, which the choice has changed by then.
  const controlsRef = useRef(controls);

  useEffect(() => {
    controlsRef.current = controls;
  }, [controls]);

  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current !== null) window.clearTimeout(autoAdvanceTimerRef.current);
    };
  }, []);

  return useCallback(
    (question, optionLabel) => {
      if (!asksQuestion(controlsRef.current, requestKey, question.id)) return;
      controlsRef.current.onToggleOption(question.id, optionLabel);
      if (question.multiSelect) return;
      if (autoAdvanceTimerRef.current !== null) window.clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = window.setTimeout(() => {
        autoAdvanceTimerRef.current = null;
        // Another way to choose may have moved the question on first.
        const current = controlsRef.current;
        if (asksQuestion(current, requestKey, question.id)) current.onAdvance();
      }, advanceAfterMs);
    },
    [advanceAfterMs, requestKey],
  );
}

export function usePendingQuestion(
  controls: PendingQuestionControls,
  options: {
    /** The number keys choose for the question in view only. */
    readonly keys?: boolean;
    readonly advanceAfterMs?: number;
  } = {},
) {
  const { keys = true, advanceAfterMs } = options;
  const { prompt, isResponding, answers, questionIndex } = controls;
  const progress = derivePendingUserInputProgress(prompt.questions, answers, questionIndex);
  const { activeQuestion } = progress;
  const selectOption = useSelectOption(controls, advanceAfterMs);
  const selectFromKey = useEffectEvent(selectOption);

  // Number keys 1-9 choose an option while focus is outside editable fields.
  usePaneEffect(() => {
    if (!keys || !activeQuestion || isResponding) return;
    const handler = (event: globalThis.KeyboardEvent) => {
      if (shouldIgnoreGlobalNavigationShortcut(event)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
      if (
        target instanceof HTMLElement &&
        target.closest('[contenteditable]:not([contenteditable="false"])')
      ) {
        return;
      }
      const digit = Number.parseInt(event.key, 10);
      if (Number.isNaN(digit) || digit < 1 || digit > 9) return;
      const option = activeQuestion.options[digit - 1];
      if (!option) return;
      event.preventDefault();
      selectFromKey(activeQuestion, option.label);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [activeQuestion, isResponding, keys]);

  return { progress, activeQuestion, selectOption };
}
