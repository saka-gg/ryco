import { useMemo } from "react";

import { DiffPanelLoadingState } from "./DiffPanelShell";
import { PreviewReadFailure, usePreviewRetryKey } from "./PreviewReadFailure";
import { previewSvgDataUrl } from "./PreviewPanel.logic";
import {
  useRasterPreviewImageUrl,
  type RasterPreviewInput,
  type PreviewImageState,
} from "./useRasterPreviewImageUrl";

interface PreviewImageInput extends RasterPreviewInput {
  /** SVG source from the regular text read; unused for raster images. */
  readonly svgContents: string | undefined;
}

/**
 * SVG markup comes from the text read and renders from a `data:` URL, never a
 * same-origin `blob:` one: opened in its own tab, a blob SVG would run its
 * scripts with the app's origin.
 */
function usePreviewImageUrl(input: PreviewImageInput): PreviewImageState {
  const raster = useRasterPreviewImageUrl(input);
  const { source, svgContents } = input;
  const svgUrl = useMemo(
    () => (source === "svg" && svgContents !== undefined ? previewSvgDataUrl(svgContents) : null),
    [source, svgContents],
  );
  if (source === "raster") return raster;
  return svgUrl === null ? { status: "loading" } : { status: "ready", url: svgUrl };
}

/** A failed read can be tried again in place: the retry remounts the image and reads it anew. */
export function PreviewImage(props: PreviewImageInput) {
  const [attempt, retry] = usePreviewRetryKey();
  return <PreviewImageView key={attempt} {...props} onRetry={retry} />;
}

function PreviewImageView(props: PreviewImageInput & { readonly onRetry: () => void }) {
  const image = usePreviewImageUrl(props);
  if (image.status === "loading") {
    return <DiffPanelLoadingState label="Loading image..." />;
  }
  if (image.status === "error") {
    return <PreviewReadFailure message={image.message} onRetry={props.onRetry} />;
  }
  return (
    <div className="flex min-h-0 flex-1 justify-center overflow-auto bg-background/70 p-3">
      <img
        alt={props.relativePath}
        className="max-h-full max-w-full object-contain"
        decoding="async"
        draggable={false}
        src={image.url}
      />
    </div>
  );
}
