import type { ChangeRequestActivity, SourceControlChangeRequestDetail } from "@ryco/contracts";
import { utf8ByteLength } from "@ryco/shared/byteSize";
import { requiresReviewViewerId } from "@ryco/shared/reviewDraftTransfer";

/** One explicit, read-only copy of the complete PR comparison per checkout. */
export interface OfflineReviewScope {
  readonly environmentId: string;
  readonly projectId: string;
  readonly cwd: string;
  readonly number: number;
}

export interface OfflineReviewIdentity extends OfflineReviewScope {
  readonly provider: string;
  readonly url: string;
  readonly viewer: string;
  readonly viewerId?: string;
  readonly headSha: string;
  readonly baseSha: string;
  readonly baseRefName: string;
}

/** Deliberately excludes activity, unpublished drafts, permissions and remote credentials. */
export interface OfflineReview extends OfflineReviewIdentity {
  readonly version: 1;
  readonly title: string;
  readonly patch: string;
  readonly savedAt: number;
}

export const OFFLINE_REVIEW_MAX_BYTES = 512 * 1024;
export const OFFLINE_REVIEW_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function offlineReviewKey(scope: OfflineReviewScope): string {
  return JSON.stringify([scope.environmentId, scope.projectId, scope.cwd, scope.number]);
}

export function sameOfflineReview(a: OfflineReviewIdentity, b: OfflineReviewIdentity): boolean {
  return (
    offlineReviewKey(a) === offlineReviewKey(b) &&
    a.provider === b.provider &&
    a.url === b.url &&
    a.viewer === b.viewer &&
    a.viewerId === b.viewerId &&
    a.headSha === b.headSha &&
    a.baseSha === b.baseSha &&
    a.baseRefName === b.baseRefName
  );
}

function validField(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    !/\p{Cc}/u.test(value)
  );
}

function objectId(value: unknown): value is string {
  return typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(value);
}

function safeUrl(value: unknown): value is string {
  if (!validField(value, 4096)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname !== "/"
    );
  } catch {
    return false;
  }
}

/** Also used to project a record into the metadata-only index. */
export function decodeOfflineReviewIdentity(input: unknown): OfflineReviewIdentity | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const value = input as OfflineReviewIdentity;
  if (
    !(
      validField(value.environmentId, 512) &&
      validField(value.projectId, 512) &&
      validField(value.cwd, 4096) &&
      Number.isSafeInteger(value.number) &&
      value.number > 0 &&
      validField(value.provider, 64) &&
      value.provider !== "unknown" &&
      safeUrl(value.url) &&
      validField(value.viewer, 512) &&
      (value.viewerId === undefined
        ? !requiresReviewViewerId(value.provider)
        : validField(value.viewerId, 512)) &&
      validField(value.baseRefName, 1024) &&
      objectId(value.headSha) &&
      objectId(value.baseSha)
    )
  )
    return null;
  return {
    environmentId: value.environmentId,
    projectId: value.projectId,
    cwd: value.cwd,
    number: value.number,
    provider: value.provider,
    url: value.url,
    viewer: value.viewer,
    ...(value.viewerId ? { viewerId: value.viewerId } : {}),
    headSha: value.headSha,
    baseSha: value.baseSha,
    baseRefName: value.baseRefName,
  };
}

/** Call with the current detail and activity of the same authenticated session.
 * A branch label or an abbreviated SHA does not uniquely identify a patch. */
export function offlineReviewIdentity(
  scope: OfflineReviewScope,
  detail: Pick<
    SourceControlChangeRequestDetail,
    "provider" | "number" | "url" | "headSha" | "baseSha" | "baseRefName"
  > | null,
  activity:
    | (Pick<ChangeRequestActivity, "provider" | "number" | "headSha"> & {
        readonly viewer: { readonly login: string; readonly id?: string } | null;
      })
    | null,
): OfflineReviewIdentity | null {
  if (
    !detail?.headSha ||
    !detail.baseSha ||
    !activity?.viewer ||
    detail.provider !== activity.provider ||
    detail.number !== scope.number ||
    activity.number !== scope.number ||
    detail.headSha !== activity.headSha
  )
    return null;
  return decodeOfflineReviewIdentity({
    ...scope,
    provider: detail.provider,
    url: detail.url,
    viewer: activity.viewer.login,
    viewerId: activity.viewer.id,
    headSha: detail.headSha,
    baseSha: detail.baseSha,
    baseRefName: detail.baseRefName,
  });
}

/** A provider may supply a warning preamble when it omitted changes.
 * The patch is still readable online, including the affected file headers. */
export function completeOfflinePatch(
  patch: string,
  parsedFiles: number,
  expectedFiles: number | undefined,
): boolean {
  return (
    patch.startsWith("diff --git ") &&
    parsedFiles > 0 &&
    (expectedFiles === undefined || parsedFiles === expectedFiles)
  );
}

export function createOfflineReview(
  identity: OfflineReviewIdentity,
  title: string,
  patch: string,
  savedAt = Date.now(),
): OfflineReview | null {
  const fields = decodeOfflineReviewIdentity(identity);
  if (
    !fields ||
    !validField(title, 4096) ||
    !Number.isSafeInteger(savedAt) ||
    savedAt < 0 ||
    typeof patch !== "string" ||
    patch.length > OFFLINE_REVIEW_MAX_BYTES ||
    !patch.startsWith("diff --git ") ||
    patch.includes("\u0000")
  )
    return null;
  // Copy only these fields, even if a caller supplied a larger object.
  const record: OfflineReview = {
    version: 1,
    ...fields,
    title,
    patch,
    savedAt,
  };
  return utf8ByteLength(JSON.stringify(record)) <= OFFLINE_REVIEW_MAX_BYTES ? record : null;
}

/** Treat a malformed, expired or out-of-scope stored answer as a miss. */
export function decodeOfflineReview(
  value: unknown,
  scope: OfflineReviewScope,
  now = Date.now(),
): OfflineReview | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as OfflineReview;
  if (
    candidate.version !== 1 ||
    candidate.environmentId !== scope.environmentId ||
    candidate.projectId !== scope.projectId ||
    candidate.cwd !== scope.cwd ||
    candidate.number !== scope.number ||
    !Number.isSafeInteger(candidate.savedAt) ||
    !Number.isSafeInteger(now) ||
    candidate.savedAt > now ||
    now - candidate.savedAt >= OFFLINE_REVIEW_MAX_AGE_MS
  )
    return null;
  return createOfflineReview(candidate, candidate.title, candidate.patch, candidate.savedAt);
}
