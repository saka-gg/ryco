import { EnvironmentId, ThreadId } from "@ryco/contracts";

import { ThreadLiveWorkContext, type ThreadLiveWork } from "../delegation/threadLiveWork";
import { ComposerDeck } from "./ComposerDeck";
import { ComposerDeckContext, type ComposerDeckModel } from "./composerDeckContext";

const nothing = () => {};
const accept = async () => {};

/** A chat where nothing runs and nobody asks; override any part. */
export function makeDeckModel(overrides: Partial<ComposerDeckModel> = {}): ComposerDeckModel {
  const environmentId = overrides.environmentId ?? EnvironmentId.make("deck-env");
  const threadId = overrides.threadId ?? ThreadId.make("deck-thread");
  return {
    environmentId,
    threadId,
    threadKey: `${environmentId}:${threadId}`,
    cwd: null,
    watches: null,
    queue: {
      rows: [],
      onRemove: nothing,
      onEdit: nothing,
      getEditUnavailableReason: () => null,
      onMove: nothing,
      onPlace: nothing,
      showSteerAction: false,
      getSteerUnavailableReason: () => null,
      onSteer: nothing,
    },
    goal: null,
    approvals: { pending: [], respondingIds: [], onRespond: accept, canRedirect: () => false },
    question: null,
    optional: {
      inputs: [],
      session: null,
      disabledReason: null,
      onRespond: accept,
      onSendAsMessage: accept,
      uploads: null,
    },
    activities: [],
    requestsDisabledReason: null,
    showHandler: () => null,
    onFocusMessage: nothing,
    plan: null,
    ...overrides,
  };
}

/** The deck of such a chat, without the composer below it. */
export function TestDeck(props: {
  readonly model?: Partial<ComposerDeckModel>;
  readonly liveWork?: ThreadLiveWork | null;
}) {
  return (
    <ThreadLiveWorkContext value={props.liveWork ?? null}>
      <ComposerDeckContext value={makeDeckModel(props.model)}>
        <ComposerDeck />
      </ComposerDeckContext>
    </ThreadLiveWorkContext>
  );
}
