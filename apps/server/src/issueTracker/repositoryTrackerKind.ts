import {
  RepositoryIssueTrackerKind,
  type IssueTrackerKind,
  type RepositoryIssueTrackerKind as RepositoryIssueTrackerKindType,
  type SourceControlProviderKind,
} from "@ryco/contracts";
import { Schema } from "effect";

const isRepositoryTrackerKind = Schema.is(RepositoryIssueTrackerKind);

/** The tracker a repository's source-control host provides, or null for an unrecognized host. */
export function repositoryTrackerKind(
  kind: SourceControlProviderKind,
): RepositoryIssueTrackerKindType | null {
  return isRepositoryTrackerKind(kind) ? kind : null;
}

export function isRepositoryTracker(
  tracker: IssueTrackerKind,
): tracker is RepositoryIssueTrackerKindType {
  return isRepositoryTrackerKind(tracker);
}
