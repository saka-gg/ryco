import {
  createThreadDetailEventApplier as createPhoneThreadDetailEventApplier,
  type ThreadDetailEventApplier,
} from "@ryco/mobile-core/connection/threadDetailEvents";

import { markPromotedDraftThreadByRef } from "../state/composerDraftStore";

/** The shared thread-detail applier bound to this app's draft store. */
export function createThreadDetailEventApplier(
  input: Omit<Parameters<typeof createPhoneThreadDetailEventApplier>[0], "markPromotedDraftThread">,
): ThreadDetailEventApplier {
  return createPhoneThreadDetailEventApplier({
    ...input,
    markPromotedDraftThread: markPromotedDraftThreadByRef,
  });
}
