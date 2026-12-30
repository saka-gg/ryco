import type {
  CommitSendTurnDispatchInput,
  ReturnableSentAttachment,
  ReturnedSentMessage,
} from "@ryco/client-runtime/state/composer";
import type { MessageId, ModelSelection } from "@ryco/contracts";

import type { PhoneCore } from "../../runtime.ts";
import type { OptimisticUserMessage } from "../composer/model/optimisticUserMessagesModel.ts";

/**
 * What the conversation needs from the composer, by scoped thread key. The composer feature
 * connects itself; until it does nothing is on its way, and "Edit from here" is not offered,
 * because nothing could take the message back.
 */
export interface ThreadComposerPort<Attachment = unknown> {
  readonly subscribe: (listener: () => void) => () => void;
  /** A send is on its way: the chat cannot be rewound under it. */
  readonly sendBusy: (threadKey: string) => boolean;
  /** Messages sent from this phone the machine has not echoed yet; the same list until it changes. */
  readonly pendingMessages: (threadKey: string) => ReadonlyArray<OptimisticUserMessage> | undefined;
  /** The message shows before the machine confirmed it. */
  readonly isSending: (threadKey: string, messageId: string) => boolean;
  /**
   * Puts a text the reader confirmed in the chat's queue, as their own message with the chat's own
   * model and modes. False when the chat takes no message.
   */
  readonly queueText: (threadKey: string, text: string) => boolean;
  /** A model picked for the next message and not sent yet. */
  readonly stagedModelSelection: (threadKey: string) => ModelSelection | null;
  /**
   * The questions a send may have to ask first, for the sends the conversation starts itself
   * (Continue, Resume now). Without them the shared send engine refuses instead of asking.
   */
  readonly sendReview?: Pick<
    CommitSendTurnDispatchInput,
    "claudeCacheReview" | "skipClaudeResumeReview" | "confirmStopBackgroundWork"
  >;
  /** Takes back the message an "Edit from here" rewound to. */
  readonly returned: {
    /** What the composer holds now: the message's files have to fit beside them. */
    readonly heldAttachments: (threadKey: string) => ReadonlyArray<{ readonly sizeBytes: number }>;
    /** Why this app cannot attach some of them, or null. */
    readonly refuse: (
      threadKey: string,
      attachments: ReadonlyArray<ReturnableSentAttachment>,
    ) => string | null;
    /** Reads one sent file from the machine, which deletes its copy with the revert. */
    readonly load: (
      threadKey: string,
      messageId: MessageId,
      attachment: ReturnableSentAttachment,
    ) => Promise<Attachment>;
    readonly hold: (threadKey: string, returned: ReturnedSentMessage<Attachment>) => void;
  };
}

function createSeat() {
  let connected: ThreadComposerPort | null = null;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    read: (): ThreadComposerPort | null => connected,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** The composer feature calls this once, when it is built. */
    connect: <Attachment>(port: ThreadComposerPort<Attachment>) => {
      // What `load` answers only ever goes back into the same port's `hold`.
      connected = port as ThreadComposerPort;
      const stop = port.subscribe(notify);
      notify();
      return () => {
        stop();
        if (connected === (port as ThreadComposerPort)) connected = null;
        notify();
      };
    },
  };
}

const seats = new WeakMap<PhoneCore, ReturnType<typeof createSeat>>();

/** Where this core's composer and its conversation meet. */
export function threadComposerSeat(core: PhoneCore): ReturnType<typeof createSeat> {
  let seat = seats.get(core);
  if (seat === undefined) {
    seat = createSeat();
    seats.set(core, seat);
  }
  return seat;
}
