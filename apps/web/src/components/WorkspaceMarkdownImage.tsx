import type { EnvironmentId } from "@ryco/contracts";
import { memo } from "react";
import { useRasterPreviewImageUrl } from "./useRasterPreviewImageUrl";

/** Inline images use the Files panel's bounded reads, MIME checks and object URL lifetime. */
export default memo(function WorkspaceMarkdownImage(props: {
  environmentId: EnvironmentId;
  cwd: string;
  relativePath: string;
  alt: string;
  title?: string;
}) {
  const image = useRasterPreviewImageUrl({ ...props, source: "raster", refreshKey: null });
  if (image.status === "error") {
    return (
      <span className="text-xs text-muted-foreground">[{props.alt || "Image unavailable"}]</span>
    );
  }
  if (image.status === "loading") {
    return <span className="text-xs text-muted-foreground">[Loading image…]</span>;
  }
  return (
    <img
      src={image.url}
      alt={props.alt}
      title={props.title}
      loading="lazy"
      decoding="async"
      draggable={false}
      className="max-h-[32rem] max-w-full rounded-lg border border-border/60 object-contain"
    />
  );
});
