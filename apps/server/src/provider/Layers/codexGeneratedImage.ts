/**
 * Codex's `imageGeneration` items: the image arrives as base64 on the completed item. It is taken
 * out of the event before anything logs or maps it, and stored as a thread attachment.
 *
 * @module codexGeneratedImage
 */
import type { GeneratedImageReference, ProviderEvent, ProviderRuntimeEvent } from "@ryco/contracts";
import { asRecord } from "@ryco/shared/unknownValue";
import { Effect } from "effect";

import { persistGeneratedImage } from "../../generatedImage.ts";

function imageGenerationItem(event: ProviderEvent): Record<string, unknown> | undefined {
  const item = asRecord(asRecord(event.payload)?.item);
  return item?.type === "imageGeneration" ? item : undefined;
}

/** The event without the image's bytes; any other event as it is. */
export function withoutGeneratedImageBytes(event: ProviderEvent): ProviderEvent {
  const item = imageGenerationItem(event);
  if (item === undefined || item.result === undefined || item.result === "") return event;
  return {
    ...event,
    payload: { ...asRecord(event.payload), item: { ...item, result: "" } },
  };
}

/** A completed generation names the image stored for it; one that left none to show has failed. */
export function withGeneratedImage(
  runtimeEvent: ProviderRuntimeEvent,
  event: ProviderEvent,
  generatedImage: GeneratedImageReference | undefined,
): ProviderRuntimeEvent {
  if (runtimeEvent.type !== "item.completed" || imageGenerationItem(event) === undefined) {
    return runtimeEvent;
  }
  return {
    ...runtimeEvent,
    payload: {
      ...runtimeEvent.payload,
      ...(generatedImage === undefined ? { status: "failed" as const } : { generatedImage }),
    },
  };
}

/**
 * Stores the image of a completed generation. Undefined for any other event, and for an image that
 * cannot be shown or stored: the turn goes on without it.
 */
export const storeCodexGeneratedImage = (
  event: ProviderEvent,
  attachmentsDir: string,
): Effect.Effect<GeneratedImageReference | undefined> => {
  const item = event.method === "item/completed" ? imageGenerationItem(event) : undefined;
  if (typeof item?.id !== "string" || typeof item.result !== "string" || item.result === "") {
    return Effect.succeed(undefined);
  }
  const { id: itemId, result: base64, revisedPrompt } = item;
  return Effect.tryPromise((signal) =>
    persistGeneratedImage({
      attachmentsDir,
      threadId: event.threadId,
      itemId,
      base64,
      prompt: typeof revisedPrompt === "string" ? revisedPrompt : undefined,
      signal,
    }),
  ).pipe(
    Effect.tap((reference) =>
      reference === null
        ? Effect.logWarning("Codex generated an image Ryco cannot show", {
            threadId: event.threadId,
            itemId,
            base64Chars: base64.length,
          })
        : Effect.void,
    ),
    Effect.map((reference) => reference ?? undefined),
    Effect.catch((cause) =>
      Effect.logWarning("Codex generated an image that could not be stored", {
        threadId: event.threadId,
        itemId,
        cause,
      }).pipe(Effect.as(undefined)),
    ),
  );
};
