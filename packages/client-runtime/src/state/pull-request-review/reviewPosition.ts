import { isLoopbackHostname } from "@ryco/shared/loopbackHost";

/**
 * A location in a review, not a credential. The receiver resolves the machine
 * and project through its own authorized catalog. Never forward the sender's
 * original URL, checkout directory, search filters, or unpublished drafts.
 */
export interface ReviewPosition {
  readonly environmentId: string;
  readonly projectId: string;
  readonly number: number;
  readonly tab: "files" | "checks" | "conversation" | "commits";
  readonly headSha: string;
  readonly baseSha?: string | undefined;
  readonly baseRefName?: string | undefined;
  readonly commit?: string | undefined;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
  readonly side?: "left" | "right" | undefined;
}

export interface ReviewRevision {
  readonly reviewHead?: string | undefined;
  readonly reviewBase?: string | undefined;
  readonly reviewTarget?: string | undefined;
}

function safeField(field: string, limit: number): boolean {
  return (
    field.length > 0 && field.length <= limit && field.trim() === field && !/\p{Cc}/u.test(field)
  );
}

function safeSegment(segment: string): boolean {
  return (
    safeField(segment, 512) &&
    segment !== "." &&
    segment !== ".." &&
    !segment.includes("/") &&
    !segment.includes("\\")
  );
}

function validRevision(sha: string): boolean {
  return /^[\da-f]{7,64}$/iu.test(sha);
}

function validPosition(position: ReviewPosition): boolean {
  const { environmentId, projectId, number, headSha, baseSha, baseRefName, commit, file, line } =
    position;
  return (
    safeSegment(environmentId) &&
    safeSegment(projectId) &&
    Number.isSafeInteger(number) &&
    number > 0 &&
    validRevision(headSha) &&
    (baseSha === undefined || validRevision(baseSha)) &&
    (baseRefName === undefined || safeField(baseRefName, 512)) &&
    (commit === undefined || validRevision(commit)) &&
    (file === undefined || (file.length <= 1024 && file.split("/").every(safeSegment))) &&
    (line === undefined || (Number.isSafeInteger(line) && line > 0))
  );
}

function addPositionParams(params: Pick<URLSearchParams, "set">, position: ReviewPosition): void {
  params.set("tab", position.tab);
  params.set("reviewHead", position.headSha);
  if (position.baseSha) params.set("reviewBase", position.baseSha);
  if (position.baseRefName) params.set("reviewTarget", position.baseRefName);
  if (position.tab !== "files") return;
  if (position.commit) params.set("commit", position.commit);
  if (position.file && position.line) {
    params.set("line", String(position.line));
    if (position.side) params.set("side", position.side);
  }
}

export function buildNativeReviewLink(position: ReviewPosition): string | null {
  if (!validPosition(position)) return null;
  const segments = [
    position.environmentId,
    position.projectId,
    "pull-requests",
    String(position.number),
  ];
  if (position.tab === "files" && position.file)
    segments.push("files", ...position.file.split("/"));
  const params = new URLSearchParams();
  addPositionParams(params, position);
  try {
    return `ryco://projects/${segments.map(encodeURIComponent).join("/")}?${params.toString().replaceAll("+", "%20")}`;
  } catch {
    return null;
  }
}

export function buildWebReviewLink(position: ReviewPosition, httpsOrigin: string): string | null {
  if (!validPosition(position)) return null;
  try {
    const source = new URL(httpsOrigin);
    if (
      source.protocol !== "https:" ||
      source.username ||
      source.password ||
      isLoopbackHostname(source.hostname, { unspecified: true, localhostSubdomains: true })
    )
      return null;
    const url = new URL("/pull-requests", source.origin);
    url.searchParams.set("env", position.environmentId);
    url.searchParams.set("project", position.projectId);
    url.searchParams.set("pr", String(position.number));
    addPositionParams(url.searchParams, position);
    if (position.tab === "files" && position.file) url.searchParams.set("file", position.file);
    // The web router JSON-decodes query values. Preserve text such as a
    // numeric branch, an all-digit object ID or a file literally named null.
    for (const key of [
      "env",
      "project",
      "reviewHead",
      "reviewBase",
      "reviewTarget",
      "commit",
      "file",
    ]) {
      const field = url.searchParams.get(key);
      if (field === null) continue;
      try {
        JSON.parse(field);
        url.searchParams.set(key, JSON.stringify(field));
      } catch {
        // Ordinary text reaches the reader verbatim.
      }
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function reviewRevisionStatus(
  expected: ReviewRevision,
  detail:
    | {
        readonly headSha?: string | null | undefined;
        readonly baseSha?: string | null | undefined;
        readonly baseRefName?: string | null | undefined;
      }
    | null
    | undefined,
): "none" | "pending" | "changed" | "current" {
  const { reviewHead, reviewBase, reviewTarget } = expected;
  if (reviewHead === undefined && reviewBase === undefined && reviewTarget === undefined)
    return "none";
  if (
    !reviewHead ||
    !validRevision(reviewHead) ||
    (reviewBase !== undefined && !validRevision(reviewBase)) ||
    (reviewTarget !== undefined && !safeField(reviewTarget, 512))
  )
    return "changed";
  if (!detail?.headSha) return "pending";
  if (
    reviewHead.toLowerCase() !== detail.headSha.toLowerCase() ||
    (reviewBase !== undefined && reviewBase.toLowerCase() !== detail.baseSha?.toLowerCase()) ||
    (reviewTarget !== undefined && reviewTarget !== detail.baseRefName)
  )
    return "changed";
  return "current";
}
