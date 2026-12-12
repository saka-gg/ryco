import { reviewDraftKey } from "@ryco/client-runtime/state/pull-request-review";
import { usePromptStashStore } from "../src/promptStashStore";
import { usePullRequestReviewDraftStore } from "../src/pullRequestReviewDraftStore";

// Loaded independently into each Playwright page by browserStorageConcurrency.test.ts.
export function editReview(number: number, summary: string) {
  const key = reviewDraftKey({ environmentId: "env", cwd: "/repo", number });
  const store = usePullRequestReviewDraftStore.getState();
  store.setSummary(key, "Typing");
  store.setSummary(key, summary);
}

export function reviewSummaries() {
  const drafts = usePullRequestReviewDraftStore.getState().draftsByKey;
  return Object.values(drafts)
    .map((draft) => draft.summary)
    .toSorted();
}

export function push(id: string) {
  return usePromptStashStore.getState().stashEntry({
    id,
    createdAt: new Date().toISOString(),
    prompt: id,
    attachments: [],
    pendingImageCount: 0,
    droppedImageNames: [],
    unreadableImageNames: [],
  });
}

export function ids() {
  return usePromptStashStore
    .getState()
    .entries.map((entry) => entry.id)
    .toSorted();
}

export async function takeAll(ids: string[]) {
  const results = await Promise.all(ids.map((id) => usePromptStashStore.getState().takeEntry(id)));
  return results.flatMap(({ entry }) => (entry ? [entry.id] : []));
}
