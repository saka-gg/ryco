import type { Thread } from "@ryco/client-runtime/state/threads";
import {
  deriveThreadActivityViewModel,
  createTimelineEntryIndex,
  type ThreadActivityViewModel,
  type TimelineEntry,
} from "@ryco/client-runtime/state/session";

export interface ThreadTimeline {
  readonly viewModel: ThreadActivityViewModel;
  readonly timeline: ReadonlyArray<TimelineEntry>;
}

/**
 * The activity view model of each activities list (the store's array) and latest turn. The
 * thread screen's chrome and its feed each build a timeline of the same thread; both read the
 * view model from here, so a streamed activity derives it once, not once per builder.
 */
type LatestTurnId = NonNullable<Thread["latestTurn"]>["turnId"] | null;

const viewModelByActivities = new WeakMap<
  Thread["activities"],
  { readonly turnId: LatestTurnId; readonly viewModel: ThreadActivityViewModel }
>();

function activityViewModelOf(
  activities: Thread["activities"],
  turnId: LatestTurnId,
): ThreadActivityViewModel {
  const known = viewModelByActivities.get(activities);
  if (known && known.turnId === turnId) return known.viewModel;
  const viewModel = deriveThreadActivityViewModel(activities, turnId);
  viewModelByActivities.set(activities, { turnId, viewModel });
  return viewModel;
}

/** One builder per mounted timeline; activity work survives text-only updates. */
export function createThreadTimelineBuilder() {
  const index = createTimelineEntryIndex();
  return (thread: Thread | null | undefined): ThreadTimeline | null => {
    if (!thread) return null;
    const viewModel = activityViewModelOf(thread.activities, thread.latestTurn?.turnId ?? null);
    const timeline = index.update({
      messages: thread.messages,
      proposedPlans: thread.proposedPlans,
      workEntries: viewModel.workLogEntries,
      contextCompactionEntries: viewModel.contextCompactionEntries,
      contextHandoffEntries: viewModel.contextHandoffEntries,
      forkOriginEntries: viewModel.forkOriginEntries,
      userInputExchangeEntries: viewModel.userInputExchangeEntries,
    });
    return { viewModel, timeline };
  };
}

export function buildThreadTimeline(thread: Thread | null | undefined): ThreadTimeline | null {
  return createThreadTimelineBuilder()(thread);
}
