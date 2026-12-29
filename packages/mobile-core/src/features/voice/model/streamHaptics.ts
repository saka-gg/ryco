export interface StreamingMessageMark {
  readonly id: string;
  readonly textLength: number;
}

/** Growth of one reply ticks at most this often, so a fast stream reads as texture, not a buzz. */
const STREAM_HAPTIC_THROTTLE_MS = 320;

/**
 * A new stream always ticks; growth of the same stream ticks at most once per
 * throttle window.
 */
export function shouldTickStreamHaptic(input: {
  readonly previous: StreamingMessageMark | null;
  readonly latest: StreamingMessageMark | null;
  readonly lastTickAt: number;
  readonly now: number;
}): boolean {
  const { previous, latest } = input;
  if (latest === null) return false;
  if (previous?.id !== latest.id) return true;
  if (latest.textLength <= previous.textLength) return false;
  return input.now - input.lastTickAt >= STREAM_HAPTIC_THROTTLE_MS;
}

/** The newest reply still streaming, with how much text it has. */
export function streamingReply(
  messages: ReadonlyArray<{
    readonly id: string;
    readonly role: string;
    readonly text: string;
    readonly streaming: boolean;
  }>,
): StreamingMessageMark | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "assistant" && message.streaming) {
      return { id: message.id, textLength: message.text.length };
    }
  }
  return null;
}
