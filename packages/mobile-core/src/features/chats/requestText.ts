import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "@ryco/client-runtime/state/composer";
import {
  derivePendingApprovals,
  derivePendingUserInputs,
  findLatestProposedPlan,
  pendingApprovalReason,
} from "@ryco/client-runtime/state/session";
import {
  createThreadStructureSelectorByRef,
  useStore,
  type Thread,
} from "@ryco/client-runtime/state/threads";
import type { ScopedThreadRef } from "@ryco/contracts";

import { oneLine, type HomeChat, type HomeStatus } from "./model/homeListModel.ts";
import type { HomeTexts } from "./model/homeWords.ts";

const APPROVAL_KIND = {
  command: "request.command",
  "file-read": "request.fileRead",
  "file-change": "request.fileChange",
} as const;

/** One line of what a waiting chat asks, from its loaded conversation; null when it is not there. */
export function requestTextOf(
  thread: Pick<Thread, "activities" | "proposedPlans" | "latestTurn">,
  status: HomeStatus,
  t: HomeTexts,
): string | null {
  switch (status) {
    case "approval": {
      const approval = derivePendingApprovals(thread.activities)[0];
      if (approval === undefined) return null;
      const asked = approval.detail?.trim() || pendingApprovalReason(approval);
      return oneLine(asked || t(APPROVAL_KIND[approval.requestKind]));
    }
    case "question": {
      const question = derivePendingUserInputs(thread.activities)[0]?.questions[0];
      return question === undefined ? null : oneLine(question.question);
    }
    case "plan": {
      const plan = findLatestProposedPlan(thread.proposedPlans, thread.latestTurn?.turnId ?? null);
      if (plan === null) return null;
      // Its title mostly says what the chat's title says; its first words say what it does.
      const first = stripDisplayedPlanMarkdown(plan.planMarkdown)
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line !== "" && !line.startsWith("#"))
        ?.replace(/^(?:[-*+]|\d+[.)])\s+/u, "")
        .replace(/[*`_]/gu, "");
      const text = first || proposedPlanTitle(plan.planMarkdown);
      return text ? oneLine(text) : null;
    }
    default:
      return null;
  }
}

/** Reads the texts of a few chats, and each again only once its conversation changed. */
export function createRequestTexts() {
  type Select = ReturnType<typeof createThreadStructureSelectorByRef>;
  interface Known {
    readonly select: Select;
    thread?: Thread | undefined;
    status?: HomeStatus;
    t?: HomeTexts;
    text: string | null;
  }
  let known = new Map<string, Known>();

  const readOne = (ref: ScopedThreadRef, status: HomeStatus, t: HomeTexts): string | null => {
    const key = scopedThreadKey(ref);
    let entry = known.get(key);
    if (entry === undefined) {
      entry = { select: createThreadStructureSelectorByRef(ref), text: null };
      known.set(key, entry);
    }
    const thread = entry.select(useStore.getState());
    if (thread !== entry.thread || status !== entry.status || t !== entry.t) {
      entry.thread = thread;
      entry.status = status;
      entry.t = t;
      entry.text = thread === undefined ? null : requestTextOf(thread, status, t);
    }
    return entry.text;
  };

  return {
    /** The text of each chat that has one. Chats that are not asked for are forgotten. */
    read: (chats: ReadonlyArray<HomeChat>, t: HomeTexts): ReadonlyMap<string, string> => {
      const wanted = new Set(chats.map((chat) => chat.key));
      known = new Map([...known].filter(([key]) => wanted.has(key)));
      return new Map(
        chats.flatMap(({ key, row, status }) => {
          const text = readOne(row, status, t);
          return text === null ? [] : [[key, text] as const];
        }),
      );
    },
  };
}
