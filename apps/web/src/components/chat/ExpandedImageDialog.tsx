import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { usePaneEffect, usePaneFocus } from "./PaneFocus";
import { memo, useCallback, useEffect, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, XIcon } from "lucide-react";
import { hasNoShortcutModifiers } from "../../keybindings";
import { useGrowingView } from "../../lib/growFrom";
import { attachmentDownloadUrl } from "./AttachmentVideo";
import { Button } from "../ui/button";
import {
  VIEWER_ICON_BUTTON_CLASS_NAME,
  VIEWER_ICON_CLASS_NAME,
  VIEWER_TEXT_BUTTON_CLASS_NAME,
} from "./viewerBar";
import { ZoomableImage } from "./ZoomableImage";
import { withoutImageExtension, type ExpandedImagePreview } from "./ExpandedImagePreview";

interface ExpandedImageDialogProps {
  preview: ExpandedImagePreview;
  onClose: () => void;
  /** Cover the desktop chat column, growing out of the image that was pressed. */
  contained?: boolean;
}

/** The shown preview, re-synced whenever the parent hands over a new one. */
function useExpandedImageNavigation(initialPreview: ExpandedImagePreview) {
  const [preview, setPreview] = useState(initialPreview);

  // Sync when the parent hands us a new preview reference.
  useEffect(() => {
    setPreview(initialPreview);
  }, [initialPreview]);

  const navigateImage = useCallback((direction: -1 | 1) => {
    setPreview((existing) => {
      if (existing.images.length <= 1) return existing;
      const nextIndex =
        (existing.index + direction + existing.images.length) % existing.images.length;
      if (nextIndex === existing.index) return existing;
      return { ...existing, index: nextIndex };
    });
  }, []);

  return [preview, navigateImage] as const;
}

/** The arrow key's direction, when it should page through more than one image. */
function navigationDirection(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  imageCount: number,
): -1 | 1 | null {
  if (imageCount <= 1 || !hasNoShortcutModifiers(event)) return null;
  if (event.key === "ArrowLeft") return -1;
  if (event.key === "ArrowRight") return 1;
  return null;
}

export const ExpandedImageDialog = memo(function ExpandedImageDialog({
  preview: initialPreview,
  onClose: onClosed,
  contained = false,
}: ExpandedImageDialogProps) {
  const paneFocused = usePaneFocus();
  const [preview, navigateImage] = useExpandedImageNavigation(initialPreview);
  const [viewRef, onClose] = useGrowingView(contained ? initialPreview.from : null, onClosed);

  usePaneEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!hasNoShortcutModifiers(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      const direction = navigationDirection(event, preview.images.length);
      if (direction === null) return;
      event.preventDefault();
      event.stopPropagation();
      navigateImage(direction);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigateImage, onClose, preview.images.length]);

  if (!preview.images[preview.index]) return null;

  if (!paneFocused) return null;

  return contained ? (
    <div
      ref={viewRef}
      tabIndex={-1}
      className="absolute inset-0 z-50 flex flex-col overflow-hidden bg-background pt-[var(--chat-header-clearance,0px)] outline-none [-webkit-app-region:no-drag]"
      role="dialog"
      aria-modal="true"
      aria-label="Expanded image preview"
    >
      <ExpandedImageView preview={preview} onClose={onClose} onNavigate={navigateImage} />
    </div>
  ) : (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4 py-6 [-webkit-app-region:no-drag]"
      role="dialog"
      aria-modal="true"
      aria-label="Expanded image preview"
    >
      <ExpandedImageStage preview={preview} onClose={onClose} onNavigate={navigateImage} />
    </div>
  );
});

/** The preview over a chat column: the image under one line with its name and what to do. */
function ExpandedImageView(props: {
  preview: ExpandedImagePreview;
  onClose: () => void;
  onNavigate: (direction: -1 | 1) => void;
}) {
  const { preview, onClose, onNavigate } = props;
  const item = preview.images[preview.index];
  if (!item) return null;
  const choose = preview.choose?.(item.name) ?? null;
  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border pr-2 pl-4 text-[13px]">
        <span className="min-w-0 truncate" title={item.name}>
          {withoutImageExtension(item.name)}
        </span>
        {preview.images.length > 1 ? (
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {preview.index + 1} of {preview.images.length}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {preview.images.length > 1 ? (
            <>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className={VIEWER_ICON_BUTTON_CLASS_NAME}
                aria-label="Previous image"
                onClick={() => onNavigate(-1)}
              >
                <ChevronLeftIcon className={VIEWER_ICON_CLASS_NAME} />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className={VIEWER_ICON_BUTTON_CLASS_NAME}
                aria-label="Next image"
                onClick={() => onNavigate(1)}
              >
                <ChevronRightIcon className={VIEWER_ICON_CLASS_NAME} />
              </Button>
            </>
          ) : null}
          {choose ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={VIEWER_TEXT_BUTTON_CLASS_NAME}
              onClick={() => {
                onClose();
                choose();
              }}
            >
              Use this one
            </Button>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            className={VIEWER_ICON_BUTTON_CLASS_NAME}
            aria-label={`Download ${item.name}`}
            render={
              // oxlint-disable-next-line jsx-a11y/anchor-has-content -- Button supplies the content
              <a href={attachmentDownloadUrl(item.src, item.name)} download={item.name} />
            }
          >
            <DownloadIcon className={VIEWER_ICON_CLASS_NAME} />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className={VIEWER_ICON_BUTTON_CLASS_NAME}
            onClick={onClose}
            aria-label="Close image preview"
          >
            <XIcon className={VIEWER_ICON_CLASS_NAME} />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 p-4">
        <div className="grid size-full place-items-center overflow-hidden [container-type:size]">
          <ZoomableImage
            image={item}
            boxClassName="rounded-[14px]"
            className="max-h-[100cqh] max-w-[100cqw] rounded-[14px] border-0 shadow-none"
          />
        </div>
      </div>
    </>
  );
}

/**
 * The full-window preview as a real modal dialog, for images shown inside
 * other dialogs (Markdown bodies in the project explorer, for one). It nests
 * under any open dialog, so Escape and outside clicks close only the preview,
 * and focus stays inside it until it closes.
 */
export const ExpandedImageModal = memo(function ExpandedImageModal({
  preview: initialPreview,
  onClose,
}: Omit<ExpandedImageDialogProps, "contained">) {
  const [preview, navigateImage] = useExpandedImageNavigation(initialPreview);
  if (!preview.images[preview.index]) return null;

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Popup
          aria-label="Expanded image preview"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4 py-6 outline-none transition-opacity duration-(--app-motion-duration-pop) data-ending-style:opacity-0 data-starting-style:opacity-0 [-webkit-app-region:no-drag]"
          onKeyDown={(event) => {
            const direction = navigationDirection(event, preview.images.length);
            if (direction === null) return;
            event.preventDefault();
            event.stopPropagation();
            navigateImage(direction);
          }}
        >
          <ExpandedImageStage preview={preview} onClose={onClose} onNavigate={navigateImage} />
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
});

function ExpandedImageStage({
  preview,
  onClose,
  onNavigate,
}: {
  preview: ExpandedImagePreview;
  onClose: () => void;
  onNavigate: (direction: -1 | 1) => void;
}) {
  const item = preview.images[preview.index];
  if (!item) return null;
  return (
    <>
      <button
        type="button"
        className="absolute inset-0 z-0 cursor-zoom-out"
        aria-label="Close image preview"
        onClick={onClose}
      />
      {preview.images.length > 1 && (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="absolute left-2 top-1/2 z-20 -translate-y-1/2 text-white/90 hover:bg-white/10 hover:text-white sm:left-6"
          aria-label="Previous image"
          onClick={() => onNavigate(-1)}
        >
          <ChevronLeftIcon className="size-5" />
        </Button>
      )}
      <div className="relative isolate z-10 max-h-[92vh] max-w-[92vw]">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="absolute right-2 top-2 z-20"
          onClick={onClose}
          aria-label="Close image preview"
        >
          <XIcon />
        </Button>
        <ZoomableImage image={item} />
        <p className="mt-2 max-w-[92vw] truncate text-center text-xs text-muted-foreground/80">
          {item.name}
          {preview.images.length > 1 ? ` (${preview.index + 1}/${preview.images.length})` : ""}
        </p>
      </div>
      {preview.images.length > 1 && (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="absolute right-2 top-1/2 z-20 -translate-y-1/2 text-white/90 hover:bg-white/10 hover:text-white sm:right-6"
          aria-label="Next image"
          onClick={() => onNavigate(1)}
        >
          <ChevronRightIcon className="size-5" />
        </Button>
      )}
    </>
  );
}
