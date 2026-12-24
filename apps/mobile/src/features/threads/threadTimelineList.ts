import type { ThreadTimelineRow } from "@ryco/mobile-core/features/thread/model/threadActivityFold";
import type { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";

// What only the Expo thread screen needs for its rows: LegendList's sizing, and how a link opens
// another thread on the native stack. Per-row state and anchoring are the phone core's.

/**
 * The feed list's first-frame estimate of a row's height, before any row is measured. Legend List
 * 3 has no per-row estimate (`getEstimatedItemSize` went with v3): it learns one average per item
 * type (`threadListRowType`) from the rows it measured and uses that for the rows it has not.
 * This only seeds the first frame. From the rows' styles at the default text size: a collapsed
 * work fold is 36 pt (`min-h-8` plus `my-0.5`), a one- to three-line sent message 60 to 110 pt
 * (`py-2` around a `py-2.5` bubble of 24 pt lines), a reply typically 150 to 400 pt. A turn of
 * a message, one or two folds and a reply averages close to 100 pt.
 */
export const THREAD_LIST_ESTIMATED_ROW_SIZE = 100;

/**
 * A row's kind for the feed list (`getItemType`): rows of a kind share a measured average size,
 * so an unmeasured fold (36 pt) is not placed as if it were a reply (hundreds of points) when an
 * older page loads above the reader, and recycled containers go to rows of their own kind. An
 * open fold is its own kind: its height depends on its steps, not on the closed ones.
 */
export function threadListRowType(row: ThreadTimelineRow): string {
  if (row.kind === "activity-fold") return row.expanded ? "fold-open" : "fold";
  const entry = row.entry;
  if (entry.kind === "message") return entry.message.role === "user" ? "sent" : "reply";
  return entry.kind;
}

/** The params of the Thread route; `messageId` opens it scrolled to that message. */
export interface ThreadRouteParams {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId?: MessageId;
}

interface NavigationStateLike {
  readonly index: number;
  readonly routes: ReadonlyArray<{
    readonly key: string;
    readonly name: string;
    readonly params?: object | undefined;
  }>;
}

export type OpenThreadNavigation =
  /**
   * The thread is the previous screen: go back instead of stacking a second copy of it, after
   * pointing that screen at the message (`anchor`) when there is one.
   */
  | {
      readonly kind: "back";
      readonly anchor: {
        readonly routeKey: string;
        readonly params: { readonly messageId: MessageId };
      } | null;
    }
  /** Push, so Back returns here; `navigate` would reuse this screen and drop it from the stack. */
  | { readonly kind: "push"; readonly params: ThreadRouteParams };

/** How a link on a thread screen opens another thread of the same environment. */
export function resolveOpenThreadNavigation(input: {
  readonly state: NavigationStateLike | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId | null;
}): OpenThreadNavigation {
  const { state, environmentId, threadId, messageId } = input;
  const previous = state ? state.routes[state.index - 1] : undefined;
  const params = previous?.params as
    | { readonly environmentId?: unknown; readonly threadId?: unknown }
    | undefined;
  if (
    previous?.name === "Thread" &&
    params?.environmentId === environmentId &&
    params.threadId === threadId
  ) {
    return {
      kind: "back",
      anchor: messageId ? { routeKey: previous.key, params: { messageId } } : null,
    };
  }
  return {
    kind: "push",
    params: { environmentId, threadId, ...(messageId ? { messageId } : {}) },
  };
}
