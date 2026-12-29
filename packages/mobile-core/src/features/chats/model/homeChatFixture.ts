import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileHomeMessages } from "@ryco/client-runtime/i18n/messages/mobileHome";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import type { HomeChat } from "./homeListModel.ts";
import type { InboxThreadRow } from "./inboxModel.ts";

/** The English texts. */
export const t = sourceTranslator(mobileHomeMessages);

const STUDIO = EnvironmentId.make("studio");

export const homeChatKey = (id: string) =>
  scopedThreadKey(scopeThreadRef(STUDIO, ThreadId.make(id)));

/** A chat for the tests of the home list: done, at rest and on the machine Studio. */
export const homeChat = (
  id: string,
  fields: Partial<HomeChat> = {},
  row: Partial<InboxThreadRow> = {},
): HomeChat => ({
  key: homeChatKey(id),
  row: {
    key: homeChatKey(id),
    environmentId: STUDIO,
    threadId: ThreadId.make(id),
    title: id,
    nodeLabel: "Studio",
    projectLabel: "ryco",
    project: null,
    isChat: false,
    isWorktree: true,
    worktreeLabel: "fix/login",
    contextLabel: "",
    state: "idle",
    statusLabel: "Idle",
    updatedAt: "2026-10-15T14:00:00.000Z",
    changeRequest: null,
    roleLabel: null,
    followUpQueue: null,
    providerDriver: "claudeAgent",
    providerLabel: "Claude",
    attentionState: "active",
    snoozedUntil: null,
    canSettle: true,
    canArchive: true,
    pinned: false,
    lineage: null,
    settlementBlocker: null,
    mutationEnabled: true,
    mutationBlocker: null,
    ...row,
  },
  status: "done",
  shelf: null,
  changedAt: 0,
  startedAt: null,
  background: false,
  restedAt: 0,
  failure: null,
  limit: null,
  queued: 0,
  branch: null,
  providerLabel: null,
  pullRequest: null,
  projectKey: "p",
  projectLabel: "ryco",
  children: [],
  ...fields,
});
