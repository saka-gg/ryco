/**
 * inlineAttachmentBudget - How much of a turn's attachments one provider
 * request carries inline (base64 in the request body), per driver.
 *
 * Ryco accepts up to `PROVIDER_SEND_TURN_MAX_ATTACHMENTS` attachments and
 * `PROVIDER_SEND_TURN_MAX_ATTACHMENT_TOTAL_BYTES` per message, but each
 * upstream API caps a request on its own terms, and base64 adds a third to
 * every byte. An attachment past its driver's budget is not dropped: every
 * driver already gives the agent a path line for each attachment
 * (`attachmentPathLines`), and the one left out of the request says so
 * (`notInline`), so the agent opens it with its own tools instead. A send is
 * never refused for the budget.
 *
 * The budgets, from the upstream limits they guard:
 * - Claude (Anthropic Messages API): a request is at most 32 MB, and more than
 *   20 images in one request lowers every image's cap to 2000 px. The bundled
 *   Claude CLI already shrinks each image to its own per-image limit, but not
 *   the request as a whole.
 * - Codex (OpenAI Responses API): at most 50 MB of payload per request.
 * - Copilot, OpenCode, Cursor and other ACP agents forward to whichever model
 *   the user picked, Anthropic's among them: they get Claude's budget.
 *
 * Raw bytes are counted, so the base64 request stays under the limit with room
 * for the prompt, the system prompt and the history.
 *
 * @module inlineAttachmentBudget
 */
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@ryco/contracts";

export interface InlineAttachmentBudget {
  /** Most attachments one request carries inline. */
  readonly maxCount: number;
  /** Most raw (pre-base64) bytes one request carries inline. */
  readonly maxTotalBytes: number;
}

const MiB = 1024 * 1024;

/** Anthropic: 32 MB per request, base64 of 20 MiB is 26.7 MiB; 20 images keep full resolution. */
export const CLAUDE_INLINE_ATTACHMENT_BUDGET: InlineAttachmentBudget = {
  maxCount: Math.min(PROVIDER_SEND_TURN_MAX_ATTACHMENTS, 20),
  maxTotalBytes: 20 * MiB,
};

/** OpenAI: 50 MB of payload per request, base64 of 32 MiB is 42.7 MiB. */
export const CODEX_INLINE_ATTACHMENT_BUDGET: InlineAttachmentBudget = {
  maxCount: PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  maxTotalBytes: 32 * MiB,
};

/** Copilot, OpenCode and ACP agents may run an Anthropic model: Claude's budget. */
export const MODEL_AGNOSTIC_INLINE_ATTACHMENT_BUDGET: InlineAttachmentBudget =
  CLAUDE_INLINE_ATTACHMENT_BUDGET;

export interface InlineAttachmentSplit<T> {
  /** In their order: what the request carries. */
  readonly inline: ReadonlyArray<T>;
  /** In their order: what the agent opens from its path instead. */
  readonly notInline: ReadonlyArray<T>;
}

/**
 * Splits `candidates` (in message order) into what fits `budget` and what does
 * not. Greedy in order: one too large to fit does not stop a later, smaller
 * one from going inline, so the request carries as much as it can.
 */
export function splitInlineAttachments<T>(
  candidates: ReadonlyArray<T>,
  sizeBytes: (candidate: T) => number,
  budget: InlineAttachmentBudget,
): InlineAttachmentSplit<T> {
  const inline: T[] = [];
  const notInline: T[] = [];
  let totalBytes = 0;
  for (const candidate of candidates) {
    const bytes = sizeBytes(candidate);
    if (inline.length < budget.maxCount && totalBytes + bytes <= budget.maxTotalBytes) {
      inline.push(candidate);
      totalBytes += bytes;
    } else {
      notInline.push(candidate);
    }
  }
  return { inline, notInline };
}
