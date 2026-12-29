import type { ChangeRequestActivity, SourceControlChangeRequestDetail } from "@ryco/contracts";
import { useState } from "react";

import {
  reviewedRevision,
  reviewedRevisionChange,
  seenRevision,
  type ReviewedRevision,
} from "@ryco/mobile-core/features/pullRequests/model/pullRequestFreshness";

/** Both review screens remember the revision and account the reader first saw. */
export function useReviewedRevision(
  detail: SourceControlChangeRequestDetail | null,
  activity: ChangeRequestActivity | null,
) {
  const revision = reviewedRevision(detail, activity);
  const [seen, setSeen] = useState<ReviewedRevision | null>(null);
  const kept = seenRevision(seen, revision);
  if (kept !== seen) setSeen(kept);
  return { seen, setSeen, revision, revisionChange: reviewedRevisionChange(seen, revision) };
}
