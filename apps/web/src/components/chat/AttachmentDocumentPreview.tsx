import { useEffect, useRef, useState } from "react";
import { preloadableLazy, useLazyComponentReady } from "../../lib/preloadableLazy";
import { Button } from "../ui/button";
import { notifySurfaceLoadFailure } from "../ui/surfaceLoadFailure";
import { AttachmentFileRow, attachmentDownloadUrl } from "./AttachmentVideo";
import { attachmentPreviewKind, attachmentUrlPolicy } from "./attachmentPreview";

/** Loads the first time a document is opened. */
const LazyAttachmentDocumentDialog = preloadableLazy(() =>
  import("./AttachmentDocumentDialog").then((module) => module.AttachmentDocumentDialog),
);

export interface PreviewDocumentAttachment {
  name: string;
  mimeType: string;
  sizeBytes: number;
  previewUrl?: string | undefined;
  file?: File | null | undefined;
}

export function AttachmentPreviewButton({
  attachment,
  initiallyOpen = false,
  variant = "button",
}: {
  attachment: PreviewDocumentAttachment;
  initiallyOpen?: boolean;
  variant?: "button" | "file";
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const localResource = useRef<string | undefined>(undefined);
  const [localSource, setLocalSource] = useState<string>();
  useEffect(
    () => () => {
      if (localResource.current) URL.revokeObjectURL(localResource.current);
    },
    [],
  );
  const changeOpen = (nextOpen: boolean) => {
    if (localResource.current) URL.revokeObjectURL(localResource.current);
    localResource.current =
      nextOpen && attachment.file
        ? URL.createObjectURL(
            new Blob([attachment.file], {
              type: attachmentUrlPolicy({ mimeType: attachment.file.type, image: false }).type,
            }),
          )
        : undefined;
    setLocalSource(localResource.current);
    setOpen(nextOpen);
  };
  const dialogReady = useLazyComponentReady(LazyAttachmentDocumentDialog, open, {
    onLoadError: (error) => {
      changeOpen(false);
      notifySurfaceLoadFailure("document preview", error, () => changeOpen(true));
    },
  });
  if (!attachmentPreviewKind(attachment) || (!attachment.file && !attachment.previewUrl))
    return null;
  return (
    <div ref={cardRef} className={variant === "button" ? "contents" : undefined}>
      {variant === "file" ? (
        <>
          <AttachmentFileRow
            attachment={{
              type: "file",
              name: attachment.name,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
            }}
            onPreview={() => changeOpen(true)}
          />
          {attachment.previewUrl && (
            <a
              href={attachmentDownloadUrl(attachment.previewUrl, attachment.name)}
              download={attachment.name}
              aria-label={`Download ${attachment.name}`}
              className="block border-t border-border/60 px-3 py-2 text-xs text-muted-foreground hover:text-foreground"
            >
              Download
            </a>
          )}
        </>
      ) : (
        <Button
          ref={buttonRef}
          variant="ghost"
          size="sm"
          aria-label={`Preview ${attachment.name}`}
          onClick={() => changeOpen(true)}
        >
          Preview
        </Button>
      )}
      {dialogReady ? (
        <LazyAttachmentDocumentDialog
          attachment={{ ...attachment, previewUrl: localSource ?? attachment.previewUrl }}
          open={open}
          onOpenChange={changeOpen}
          // The whole attachment card, not just its Preview button.
          morphOrigin={() => cardRef.current?.parentElement ?? buttonRef.current}
        />
      ) : null}
    </div>
  );
}
