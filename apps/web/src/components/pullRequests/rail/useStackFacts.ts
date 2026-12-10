import type { SourceControlChangeRequestStack } from "@ryco/contracts";
import { canMergeChangeRequests } from "@ryco/shared/changeRequestHostCapabilities";
import { pullRequestsRailMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsRail";
import { useCallback, useMemo } from "react";

import { useTranslation } from "~/i18n";

import { usePullRequestSelection, usePullRequestsPage } from "../PullRequestsPageContext";
import { assessStack, type StackAssessment } from "./stackFacts.logic";

export interface StackFacts {
  readonly stack: SourceControlChangeRequestStack;
  readonly assessment: StackAssessment;
  /** "3 of 4". */
  readonly position: string;
  /** Host could not load every layer: show "Stack details unavailable", offer no merge-through. */
  readonly incomplete: boolean;
  readonly canMergeThrough: boolean;
  readonly currentNumber: number;
  /** Push to a layer (stack motion). */
  selectLayer(number: number): void;
}

/** The selected pull request's GitHub-native stack, or null when it has none. */
export function useStackFacts(): StackFacts | null {
  const { nav, model } = usePullRequestsPage();
  const selection = usePullRequestSelection();
  const t = useTranslation(pullRequestsRailMessages);
  const detail = selection.detail.data;
  const stack = detail?.stack ?? null;
  const viewer = selection.activity.data?.viewer ?? null;
  const incomplete = detail?.stackMetadataIncomplete === true;
  const currentNumber = selection.number;
  const selectLayer = useCallback(
    (number: number) => {
      if (number === currentNumber) return;
      nav.selectPullRequest(number, { via: "stack", push: true });
    },
    [currentNumber, nav],
  );
  const capabilities = model.capabilities;
  return useMemo(() => {
    // Only hosts with native stacks show one (the detail of others carries none).
    if (!capabilities.stacks || !stack || stack.entries.length < 2) return null;
    return {
      stack,
      assessment: assessStack(stack),
      position: t("stack.position", {
        position: String(stack.position),
        size: String(stack.size),
      }),
      incomplete,
      canMergeThrough:
        canMergeChangeRequests(capabilities) && !incomplete && (viewer?.canMerge ?? true),
      currentNumber,
      selectLayer,
    };
  }, [capabilities, currentNumber, incomplete, selectLayer, stack, t, viewer?.canMerge]);
}
