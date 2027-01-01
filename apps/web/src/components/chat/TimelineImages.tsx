// FILE: TimelineImages.tsx
// Purpose: The images an agent published, as tiles: up as empty places while they are being made,
//          each coming into focus when it arrives, and the one the reader picked marked.
// Layer: Chat timeline
// Exports: TimelineImages, SentImages, TimelineAttachments, ImageChoiceCtx, imageChoiceKey

import type { MessageId } from "@ryco/contracts";
import { CheckIcon } from "lucide-react";
import { createContext, memo, use, useEffect, useState, type CSSProperties } from "react";

import { cn } from "~/lib/utils";
import { isChatImageAttachment, type ChatAttachment, type ChatImageAttachment } from "../../types";
import {
  buildExpandedImagePreview,
  withoutImageExtension,
  type ExpandedImagePreview,
} from "./ExpandedImagePreview";
import { LoadableAttachment, MessageAttachments, previewSource } from "./MessageAttachments";
import type { TimelineAttachmentSource } from "./MessagesTimeline.logic";
import type { AttachmentContext } from "./useAttachmentSource";

/** A question of the thread whose options are images it shows. */
export interface ImageChoice {
  /** The option each image answers, by `imageChoiceKey`. */
  readonly labelByKey: ReadonlyMap<string, string>;
  /** The option that was picked; null while the question waits. */
  readonly picked: string | null;
  readonly onPick: ((label: string) => void) | null;
}

export const ImageChoiceCtx = createContext<ReadonlyArray<ImageChoice>>([]);

/** What an image's file name and the option that names it have in common. */
export function imageChoiceKey(name: string): string {
  return withoutImageExtension(name)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** An image stays out of focus this long once it is here, so it is seen to arrive. */
const HALF_SEEN_MS = 300;
const SINGLE_MAX_WIDTH_PX = 520;
const SINGLE_MAX_HEIGHT_PX = 360;

type Context = Pick<AttachmentContext, "environmentId" | "threadId"> & {
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
};

interface PublishedImage {
  readonly messageId: MessageId;
  readonly attachment: ChatImageAttachment;
}

/** Everything one row's messages published: their images together, then the rest. */
export function TimelineAttachments(
  props: Context & {
    readonly sources: ReadonlyArray<TimelineAttachmentSource>;
    readonly pendingImages: number;
  },
) {
  const { sources, pendingImages, ...context } = props;
  return (
    <>
      <TimelineImages {...context} sources={sources} pendingImages={pendingImages} />
      {sources.map((source) => (
        <OtherAttachments key={source.messageId} {...context} source={source} />
      ))}
    </>
  );
}

function OtherAttachments(props: Context & { readonly source: TimelineAttachmentSource }) {
  const { source, ...context } = props;
  const others = source.attachments.filter((attachment) => !isChatImageAttachment(attachment));
  return others.length === 0 ? null : (
    <MessageAttachments
      {...context}
      attachments={others}
      messageId={source.messageId}
      messageRole="assistant"
    />
  );
}

export const TimelineImages = memo(function TimelineImages(
  props: Context & {
    readonly sources: ReadonlyArray<TimelineAttachmentSource>;
    readonly pendingImages: number;
  },
) {
  const { sources, pendingImages, ...context } = props;
  const images: PublishedImage[] = sources.flatMap((source) =>
    source.attachments
      .filter(isChatImageAttachment)
      .map((attachment) => ({ messageId: source.messageId, attachment })),
  );
  const count = images.length + pendingImages;
  const choices = use(ImageChoiceCtx);
  if (count === 0) return null;
  const keys = images.map((image) => imageChoiceKey(image.attachment.name));
  // The latest question whose options are images of this row.
  const choice = choices.findLast((candidate) => keys.some((key) => candidate.labelByKey.has(key)));
  const picked = choice?.picked ?? null;
  const expand = (preview: ExpandedImagePreview, from: HTMLElement) => {
    const onPick = choice?.onPick;
    context.onImageExpand({
      ...preview,
      from,
      ...(choice && onPick
        ? {
            choose: (name: string) => {
              const label = choice.labelByKey.get(imageChoiceKey(name));
              return label === undefined ? null : () => onPick(label);
            },
          }
        : {}),
    });
  };
  return (
    <div
      className={cn(
        "timeline-images grid gap-2 max-[480px]:gap-[5px]",
        count >= 3 ? "grid-cols-3" : count === 2 ? "grid-cols-2" : "grid-cols-1",
      )}
      data-timeline-images={count}
    >
      {Array.from({ length: count }, (_, index) => {
        const image = images[index];
        const label = image && choice?.labelByKey.get(keys[index]!);
        return (
          <ImageTile
            // A tile keeps its place from empty to filled, so its image arrives in it.
            key={index}
            context={context}
            image={image}
            images={images}
            layout={count === 1 ? "single" : count === 2 ? "pair" : "grid"}
            state={
              choice === undefined
                ? "plain"
                : picked === null
                  ? "open"
                  : label === picked
                    ? "picked"
                    : "passed"
            }
            onExpand={expand}
          />
        );
      })}
    </div>
  );
});

/** The images a person sent, as small tiles over the words they go with. */
export const SentImages = memo(function SentImages(
  props: Context & {
    readonly messageId: MessageId;
    readonly images: ReadonlyArray<ChatImageAttachment>;
  },
) {
  const { messageId, images, ...context } = props;
  const published = images.map((attachment) => ({ messageId, attachment }));
  return (
    <div className="flex max-w-full flex-wrap justify-end gap-1.5" data-sent-images={images.length}>
      {published.map((image, index) => (
        <div
          key={image.attachment.id ?? index}
          className="h-[84px] w-[132px] shrink-0 max-[480px]:h-[66px] max-[480px]:w-[104px]"
        >
          <ImageTile
            context={context}
            image={image}
            images={published}
            layout="sent"
            state="plain"
            onExpand={(preview, from) => context.onImageExpand({ ...preview, from })}
          />
        </div>
      ))}
    </div>
  );
});

/** One image keeps its own shape; several share one, so they line up. */
function singleImageStyle(image: ChatAttachment | undefined): CSSProperties {
  const { width, height } =
    image && isChatImageAttachment(image) ? image : { width: undefined, height: undefined };
  if (!width || !height) return { maxWidth: SINGLE_MAX_WIDTH_PX, aspectRatio: "16 / 10" };
  return {
    maxWidth: Math.round(
      Math.min(SINGLE_MAX_WIDTH_PX, width, (width * SINGLE_MAX_HEIGHT_PX) / height),
    ),
    aspectRatio: `${width} / ${height}`,
  };
}

function ImageTile(props: {
  readonly context: Context;
  readonly image: PublishedImage | undefined;
  readonly images: ReadonlyArray<PublishedImage>;
  readonly layout: "single" | "pair" | "grid" | "sent";
  /** Whether it can be picked, was, or another one was. */
  readonly state: "plain" | "open" | "picked" | "passed";
  readonly onExpand: (preview: ExpandedImagePreview, from: HTMLElement) => void;
}) {
  const { context, image, images, layout, state } = props;
  // Up before its image: the image then comes into focus. One that was there already just shows.
  const [awaited] = useState(image === undefined);
  const [focus, setFocus] = useState<"none" | "half" | "done">(awaited ? "none" : "done");
  useEffect(() => {
    if (focus !== "half") return;
    const timeout = window.setTimeout(() => setFocus("done"), HALF_SEEN_MS);
    return () => window.clearTimeout(timeout);
  }, [focus]);
  const tileClassName =
    layout === "sent"
      ? "relative block size-full overflow-hidden rounded-[12px] bg-foreground/6 ring-1 ring-border"
      : cn(
          "timeline-image rounded-[12px] max-[480px]:rounded-[9px]",
          layout !== "single" && "aspect-[16/10]",
        );
  const style = layout === "single" ? singleImageStyle(image?.attachment) : undefined;
  if (image === undefined) {
    return (
      <div
        role="img"
        aria-label="An image is being made"
        className={tileClassName}
        data-image-focus="none"
        style={style}
      />
    );
  }
  const previewSize = layout === "grid" || layout === "sent" ? 512 : 1024;
  return (
    <LoadableAttachment
      environmentId={context.environmentId}
      threadId={context.threadId}
      messageId={image.messageId}
      attachment={image.attachment}
      previewSize={previewSize}
      placeholder={({ loading, failed, load }) => (
        <button
          type="button"
          disabled={loading}
          onClick={load}
          aria-label={`${failed ? "Could not load" : "Load"} ${image.attachment.name}`}
          className={cn(tileClassName, "text-xs text-muted-foreground")}
          data-image-focus={failed ? "done" : "none"}
          style={style}
        >
          {failed ? "Could not load. Click to retry." : null}
        </button>
      )}
    >
      {(attachment, _loaded, loadOriginal) =>
        isChatImageAttachment(attachment) && attachment.previewUrl ? (
          <button
            type="button"
            aria-label={`Preview ${attachment.name}`}
            title={attachment.name}
            className={cn(
              tileClassName,
              "cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring/70",
            )}
            data-image-focus={focus}
            data-image-choice={state === "plain" ? undefined : state}
            style={style}
            onClick={async (event) => {
              const from = event.currentTarget;
              // Opened, an image shows its original.
              const previewUrl = loadOriginal ? await loadOriginal() : attachment.previewUrl;
              if (!previewUrl) return;
              const preview = buildExpandedImagePreview(
                images.map((other) =>
                  other.attachment.id === attachment.id
                    ? { ...attachment, previewUrl }
                    : other.attachment,
                ),
                attachment.id,
              );
              if (preview) props.onExpand(preview, from);
            }}
          >
            <img
              src={previewSource(attachment.previewUrl, previewSize)}
              alt={attachment.name}
              loading={awaited ? "eager" : "lazy"}
              decoding="async"
              onLoad={() => setFocus((current) => (current === "none" ? "half" : current))}
              onError={() => setFocus("done")}
              className="absolute inset-0 size-full object-cover"
            />
            {state === "plain" ? null : (
              // There before the pick, so the tick springs in.
              <span aria-hidden className="timeline-image-tick">
                <CheckIcon />
              </span>
            )}
          </button>
        ) : (
          <div className={cn(tileClassName, "grid place-items-center text-xs")} style={style}>
            {attachment.name ?? "Image"}
          </div>
        )
      }
    </LoadableAttachment>
  );
}
