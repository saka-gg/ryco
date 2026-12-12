import { randomUUID } from "node:crypto";
import {
  SourceControlProviderError,
  WS_METHODS,
  type ReviewDraftCopy,
  type ReviewDraftTarget,
  type ReviewDraftTransferInput,
  type ReviewDraftTransferResult,
} from "@ryco/contracts";
import {
  reviewTransferRevision,
  reviewTransferSlot,
  reviewTransferTarget,
  validateReviewDraftCopy,
} from "@ryco/shared/reviewDraftTransfer";
import { Effect, Option } from "effect";
import { pausedUntilOf } from "../sourceControl/lastGoodWhilePaused.ts";
import type { WsRpcContext } from "./context.ts";

const LIFETIME_MS = 24 * 60 * 60 * 1000;
const MAX_SLOTS = 50;

interface Entry {
  readonly version: string;
  readonly revision: string;
  readonly draft: ReviewDraftCopy;
  readonly savedAt: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * One transient owner-only mailbox per node. No database rows, provider writes
 * or client identifiers. Checking the version and writing are synchronous so
 * simultaneous requests from separate sessions cannot overwrite each other.
 */
export function makeReviewDraftTransfers() {
  const slots = new Map<string, Entry>();
  const remove = (key: string) => {
    const old = slots.get(key);
    if (old) clearTimeout(old.timer);
    slots.delete(key);
  };
  return ({ target, action }: ReviewDraftTransferInput): ReviewDraftTransferResult => {
    const key = reviewTransferSlot(target);
    const revision = reviewTransferRevision(target);
    const now = Date.now();
    for (const [slot, entry] of slots) {
      if (now - entry.savedAt >= LIFETIME_MS) remove(slot);
    }
    const current = slots.get(key);
    const metadata = (entry: Entry) => ({
      version: entry.version,
      savedAt: entry.savedAt,
      comments: entry.draft.comments.length,
      current: entry.revision === revision,
    });
    const copy = current ? metadata(current) : null;
    if (action.kind === "inspect") return { status: "ok", copy };
    if ((current?.version ?? null) !== action.expectedVersion)
      return { status: "conflict", copy: null };
    if (action.kind === "remove") {
      remove(key);
      return { status: "ok", copy: null };
    }
    if (action.kind === "load") {
      if (!current || !copy?.current) return { status: "stale", copy };
      return { status: "ok", copy, draft: current.draft };
    }
    if (action.kind !== "save") return { status: "invalid", copy: null };
    const status = validateReviewDraftCopy(target, action.draft);
    if (status) return { status, copy };
    if (!current && slots.size >= MAX_SLOTS) return { status: "full", copy: null };
    remove(key);
    const version = randomUUID();
    const timer = setTimeout(() => {
      if (slots.get(key)?.version === version) slots.delete(key);
    }, LIFETIME_MS);
    timer.unref();
    const entry = { version, revision, draft: action.draft, savedAt: now, timer };
    slots.set(key, entry);
    return { status: "ok", copy: metadata(entry) };
  };
}

const byServer = new WeakMap<object, ReturnType<typeof makeReviewDraftTransfers>>();
const method = WS_METHODS.sourceControlTransferReviewDraft;

/** Re-read both the checkout's exact PR and the account the forge sees. */
const verifyReviewDraftTarget = (ctx: WsRpcContext, target: ReviewDraftTarget) =>
  Effect.gen(function* () {
    if (ctx.principal.nodeLink || Buffer.byteLength(JSON.stringify(target)) > 16 * 1024)
      return null;
    const projectMatches = ctx.projectionSnapshotQuery.getProjectShellById(target.projectId).pipe(
      Effect.map((project) => Option.isSome(project) && project.value.workspaceRoot === target.cwd),
      Effect.orElseSucceed(() => false),
    );
    if (!(yield* projectMatches)) return null;
    const provider = yield* ctx.sourceControlRegistry.resolve({ cwd: target.cwd });
    if (provider.kind !== target.provider || !provider.getChangeRequestActivity) return null;
    const input = { cwd: target.cwd, reference: String(target.number) };
    const [detail, activity] = yield* Effect.all(
      [
        provider.getChangeRequestDetail({ ...input, identityOnly: true }),
        provider.getChangeRequestActivity(input),
      ],
      { concurrency: 2 },
    );
    if (pausedUntilOf(detail) !== null || pausedUntilOf(activity) !== null) return null;
    const fresh = reviewTransferTarget(
      target.projectId,
      target.cwd,
      target.number,
      detail,
      activity,
    );
    if (!fresh || reviewTransferRevision(fresh) !== reviewTransferRevision(target)) return null;
    return (yield* projectMatches) ? provider : null;
  });

export const transferReviewDraft = (ctx: WsRpcContext, input: ReviewDraftTransferInput) =>
  verifyReviewDraftTarget(ctx, input.target).pipe(
    Effect.flatMap((verified) =>
      ctx.ownerEffect(
        method,
        Effect.sync((): ReviewDraftTransferResult => {
          if (!verified) return { status: "stale", copy: null };
          let transfer = byServer.get(ctx.sourceControlRegistry);
          if (!transfer) {
            transfer = makeReviewDraftTransfers();
            byServer.set(ctx.sourceControlRegistry, transfer);
          }
          return transfer(input);
        }),
      ),
    ),
  );

/** The user still has to press Submit. Revalidate imported drafts on that separate action. */
export function checkTransferredReview(
  ctx: WsRpcContext,
  target: ReviewDraftTarget,
  input: { cwd: string; reference: string; expectedHeadSha: string },
) {
  const rejected = new SourceControlProviderError({
    provider: target.provider,
    operation: "submitChangeRequestReview",
    detail: "The draft no longer matches this checkout, account or revision. Refresh the review.",
  });
  return ctx.ownerEffect(
    method,
    Effect.gen(function* () {
      if (
        target.cwd !== input.cwd ||
        String(target.number) !== input.reference ||
        target.headSha !== input.expectedHeadSha
      ) {
        return yield* rejected;
      }
      const verified = yield* verifyReviewDraftTarget(ctx, target);
      if (!verified) return yield* rejected;
      return yield* ctx.ownerEffect(method, Effect.succeed(verified));
    }),
  );
}
