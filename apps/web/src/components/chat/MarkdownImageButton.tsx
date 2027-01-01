import { memo, use, type ComponentPropsWithoutRef } from "react";

import { buildMarkdownImagePreview, EXPANDABLE_IMAGE_ATTRIBUTE } from "./markdownImagePreview";
import { InsideMarkdownLinkContext, MarkdownViewersContext } from "./markdownViewers";

/** An image in a message's text. Where the chat has a viewer, pressing it opens it larger. */
export const MarkdownImageButton = memo(function MarkdownImageButton(
  props: Pick<ComponentPropsWithoutRef<"img">, "src" | "title" | "referrerPolicy"> & {
    readonly alt: string;
  },
) {
  const viewers = use(MarkdownViewersContext);
  const insideLink = use(InsideMarkdownLinkContext);
  const image = (
    <img
      {...props}
      alt={props.alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      className="max-h-[32rem] max-w-full rounded-lg border border-border/60 object-contain"
    />
  );
  if (viewers === null || insideLink) return image;
  const name = props.alt.trim();
  return (
    <button
      type="button"
      {...{ [EXPANDABLE_IMAGE_ATTRIBUTE]: "" }}
      aria-label={name ? `Preview ${name}` : "Preview image"}
      title={props.title ?? "Open larger"}
      className="block w-fit max-w-full cursor-zoom-in rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      onClick={(event) => {
        const from = event.currentTarget;
        // The other images of the same message are a step away in the viewer.
        const message = from.closest<HTMLElement>(".chat-markdown") ?? from;
        const preview = buildMarkdownImagePreview(message, from);
        if (preview) viewers.openImage({ ...preview, from });
      }}
    >
      {image}
    </button>
  );
});
