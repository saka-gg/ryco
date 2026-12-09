import type { EnvironmentId } from "@ryco/contracts";
import type { ThreadTagUsage } from "@ryco/shared/threadTags";
import { create } from "zustand";

import type { InboxSidebarSectionKey, InboxSidebarStatusFilter } from "./inboxSidebarModel";

/** A logical project: its members on every machine, named as the row named it. */
export interface InboxProjectFilter {
  readonly logicalKey: string;
  readonly label: string;
}

/**
 * Inbox filters, shared by the sidebar header's Omnifield (which edits them)
 * and the Inbox list (which applies them). Session-only, like the old
 * in-list filter row: a reload starts unfiltered.
 */
interface InboxFilterStore {
  /** The Omnifield's text in Inbox mode, kept while the sidebar shows Projects. */
  readonly draft: string;
  readonly environmentId: EnvironmentId | null;
  /** Set from a row's menu; the field only shows it as a token. */
  readonly project: InboxProjectFilter | null;
  readonly status: InboxSidebarStatusFilter;
  /** A tag every listed thread carries (`tag:` in the field); null shows every thread. */
  readonly tag: string | null;
  /** The tags the Inbox's threads carry, for the field's `tag:` suggestions. */
  readonly availableTags: ReadonlyArray<ThreadTagUsage>;
  /** Rows the list shows for the current filters, for the field's hints. */
  readonly matchCount: number;
  /** Rows per section as shown; null while a status filter hides the other sections. */
  readonly sectionCounts: Readonly<Partial<Record<InboxSidebarSectionKey, number>>> | null;
  readonly setDraft: (draft: string) => void;
  readonly setEnvironmentId: (environmentId: EnvironmentId | null) => void;
  readonly setProject: (project: InboxProjectFilter | null) => void;
  readonly setStatus: (status: InboxSidebarStatusFilter) => void;
  readonly setTag: (tag: string | null) => void;
  readonly publishAvailableTags: (tags: ReadonlyArray<ThreadTagUsage>) => void;
  readonly publishCounts: (
    matchCount: number,
    sectionCounts: Readonly<Partial<Record<InboxSidebarSectionKey, number>>> | null,
  ) => void;
}

function sameCounts(
  left: Readonly<Partial<Record<string, number>>> | null,
  right: Readonly<Partial<Record<string, number>>> | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
}

function sameTagUsages(
  left: ReadonlyArray<ThreadTagUsage>,
  right: ReadonlyArray<ThreadTagUsage>,
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (usage, index) => usage.tag === right[index]!.tag && usage.count === right[index]!.count,
    )
  );
}

export const useInboxFilterStore = create<InboxFilterStore>((set, get) => ({
  draft: "",
  environmentId: null,
  project: null,
  status: "all",
  tag: null,
  availableTags: [],
  matchCount: 0,
  sectionCounts: null,
  setDraft: (draft) => set({ draft }),
  setEnvironmentId: (environmentId) => set({ environmentId }),
  setProject: (project) => set({ project }),
  setStatus: (status) => set({ status }),
  setTag: (tag) => set({ tag }),
  // The chosen tag stays while no thread carries it (like a project filter): the list then
  // shows nothing, and the token says why.
  publishAvailableTags: (tags) => {
    if (sameTagUsages(get().availableTags, tags)) return;
    set({ availableTags: tags });
  },
  publishCounts: (matchCount, sectionCounts) => {
    const state = get();
    if (state.matchCount === matchCount && sameCounts(state.sectionCounts, sectionCounts)) return;
    set({ matchCount, sectionCounts });
  },
}));
