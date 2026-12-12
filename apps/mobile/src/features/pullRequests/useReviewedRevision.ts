import type { ChangeRequestActivity, SourceControlChangeRequestDetail } from "@ryco/contracts";
import { useState } from "react";

import {
  reviewedRevision,
  reviewedRevisionChange,
  type ReviewedRevision,
} from "./pullRequestFreshness";

/** Both review screens remember the revision and account the reader first saw. */
export function useReviewedRevision(
  detail: SourceControlChangeRequestDetail | null,
  activity: ChangeRequestActivity | null,
) {
  const revision = reviewedRevision(detail, activity);
  const [seen, setSeen] = useState<ReviewedRevision | null>(null);
  if (revision !== null && seen === null) setSeen(revision);
  else if (seen !== null && seen.login === null && revision?.login)
    setSeen({ ...seen, login: revision.login, viewerId: revision.viewerId });
  return { seen, setSeen, revision, revisionChange: reviewedRevisionChange(seen, revision) };
}
