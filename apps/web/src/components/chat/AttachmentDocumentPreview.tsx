import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Button } from "../ui/button";
import { AttachmentFileRow, attachmentDownloadUrl } from "./AttachmentVideo";
import {
  ATTACHMENT_TEXT_PREVIEW_MAX_BYTES,
  attachmentPreviewKind,
  attachmentUrlPolicy,
  formatAttachmentBytes,
} from "./attachmentPreview";

const PdfAttachmentPreview = lazy(() => import("./PdfAttachmentPreview"));
const TextAttachmentPreview = lazy(() => import("./TextAttachmentPreview"));

export interface PreviewDocumentAttachment {
  name: string;
  mimeType: string;
  sizeBytes: number;
  previewUrl?: string | undefined;
  file?: File | null | undefined;
}

export function AttachmentDocumentPreview({
  attachment,
  open,
  onOpenChange,
  morphOrigin,
}: {
  attachment: PreviewDocumentAttachment;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The attachment card the preview grows out of and folds back into. */
  morphOrigin?: () => HTMLElement | null;
}) {
  const src = attachment.previewUrl;
  const kind = attachmentPreviewKind(attachment);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        className="h-[80dvh] max-w-5xl overflow-hidden"
        bottomStickOnMobile={false}
        {...(morphOrigin ? { morph: { origin: morphOrigin } } : {})}
      >
        <DialogHeader className="shrink-0 border-b pr-12">
          <DialogTitle className="truncate text-base" title={attachment.name}>
            {attachment.name}
          </DialogTitle>
          <DialogDescription>
            {formatAttachmentBytes(attachment.sizeBytes)}
            {kind === "pdf"
              ? " · PDF preview"
              : kind === "markdown"
                ? " · Markdown preview"
                : " · Text preview"}
          </DialogDescription>
          {src && (
            <a
              className="w-fit text-xs underline underline-offset-4"
              href={attachmentDownloadUrl(src, attachment.name)}
              download={attachment.name}
              aria-label={`Download ${attachment.name}`}
            >
              Download
            </a>
          )}
        </DialogHeader>
        {open &&
          src &&
          (kind === "pdf" ? (
            <Suspense
              fallback={
                <p role="status" className="p-6">
                  Loading PDF viewer…
                </p>
              }
            >
              <PdfAttachmentPreview
                key={src}
                source={{ kind: "url", url: src }}
                name={attachment.name}
              />
            </Suspense>
          ) : attachment.sizeBytes > ATTACHMENT_TEXT_PREVIEW_MAX_BYTES ? (
            <p role="status" className="p-6 text-sm">
              Text previews are limited to 512 KB. Download this file to open it.
            </p>
          ) : (
            <Suspense
              fallback={
                <p role="status" className="p-6">
                  Loading preview…
                </p>
              }
            >
              <TextAttachmentPreview key={src} src={src} markdown={kind === "markdown"} />
            </Suspense>
          ))}
      </DialogPopup>
    </Dialog>
  );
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
      <AttachmentDocumentPreview
        attachment={{ ...attachment, previewUrl: localSource ?? attachment.previewUrl }}
        open={open}
        onOpenChange={changeOpen}
        // The whole attachment card, not just its Preview button.
        morphOrigin={() => cardRef.current?.parentElement ?? buttonRef.current}
      />
    </div>
  );
}
