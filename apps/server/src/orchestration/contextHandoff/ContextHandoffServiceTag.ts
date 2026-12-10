/**
 * The context handoff document service's tag, and the digest error startup repairs. The service
 * (`ContextHandoffService.ts`, with the document builder, renderer and integrity checks) loads on
 * first use (`ContextHandoffServiceDeferred.ts`).
 *
 * @module ContextHandoffServiceTag
 */
import { Context } from "effect";

import type { ContextHandoffServiceShape } from "./ContextHandoffService.ts";

/** Why a stored context document was refused: its stored digest does not match it. */
export const CONTEXT_HANDOFF_DIGEST_MISMATCH_ERROR =
  "Stored context handoff artifact digest does not match";

export class ContextHandoffService extends Context.Service<
  ContextHandoffService,
  ContextHandoffServiceShape
>()("ryco/orchestration/contextHandoff/ContextHandoffService") {}
