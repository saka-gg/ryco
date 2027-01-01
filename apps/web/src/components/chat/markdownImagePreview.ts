import type { ExpandedImageItem, ExpandedImagePreview } from "./ExpandedImagePreview";

/** Marks the control around an image that opens larger; a body's gallery is built from these. */
export const EXPANDABLE_IMAGE_ATTRIBUTE = "data-markdown-image-expand";

function imageName(image: HTMLImageElement): string {
  const alt = image.alt.trim();
  if (alt) return alt;
  try {
    const url = new URL(image.currentSrc || image.src);
    const segment = url.protocol === "blob:" ? undefined : url.pathname.split("/").pop();
    if (segment) return decodeURIComponent(segment);
  } catch {
    // An unparsable source keeps the generic name.
  }
  return "Image";
}

function expandedImageItem(image: HTMLImageElement): ExpandedImageItem {
  return {
    // `currentSrc` is the source a `<picture>` actually chose.
    src: image.currentSrc || image.src,
    name: imageName(image),
    ...(image.naturalWidth > 0 && image.naturalHeight > 0
      ? { width: image.naturalWidth, height: image.naturalHeight }
      : {}),
  };
}

/** Builds the preview for a pressed image from every expandable image in `container`. */
export function buildMarkdownImagePreview(
  container: HTMLElement,
  trigger: HTMLElement,
): ExpandedImagePreview | null {
  const triggers = Array.from(
    container.querySelectorAll<HTMLElement>(`[${EXPANDABLE_IMAGE_ATTRIBUTE}]`),
  );
  const images: ExpandedImageItem[] = [];
  let index = -1;
  for (const candidate of triggers) {
    const image = candidate.querySelector("img");
    if (!image || !(image.currentSrc || image.src)) continue;
    if (candidate === trigger) index = images.length;
    images.push(expandedImageItem(image));
  }
  return index < 0 ? null : { images, index };
}
