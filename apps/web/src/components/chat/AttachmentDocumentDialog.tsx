import { lazy, Suspense, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import type { PreviewDocumentAttachment } from "./AttachmentDocumentPreview";
import { attachmentDownloadUrl } from "./AttachmentVideo";
import {
  ATTACHMENT_TEXT_PREVIEW_MAX_BYTES,
  attachmentPreviewKind,
  formatAttachmentBytes,
} from "./attachmentPreview";

const PdfAttachmentPreview = lazy(() => import("./PdfAttachmentPreview"));

function TextAttachmentPreview({ src, markdown }: { src: string; markdown: boolean }) {
  const [text, setText] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const response = await fetch(src, { signal: controller.signal, credentials: "include" });
      if (!response.ok || !response.body) throw new Error("Unavailable");
      const reader = response.body.getReader();
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.length;
          if (size > ATTACHMENT_TEXT_PREVIEW_MAX_BYTES) throw new Error("Too large");
          chunks.push(chunk.value);
        }
      } finally {
        await reader.cancel();
      }
      const value = new TextDecoder("utf-8", { fatal: true }).decode(
        await new Blob(chunks).arrayBuffer(),
      );
      if (value.includes("\0")) throw new Error("Binary file");
      if (!controller.signal.aborted) setText(value);
    })().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [src]);
  return failed ? (
    <p role="status" className="p-6 text-sm text-muted-foreground">
      This file cannot be previewed as UTF-8 text. Download it to open it.
    </p>
  ) : text === undefined ? (
    <p role="status" className="p-6">
      Loading preview…
    </p>
  ) : markdown ? (
    <div className="chat-markdown min-h-0 flex-1 overflow-auto break-words p-6 text-sm leading-relaxed text-foreground/80">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          // Previewing an attachment must not fetch images or open local file links.
          img: ({ alt }) => <span className="text-muted-foreground">{alt ?? "Image"}</span>,
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          table: ({ children }) => (
            <div className="chat-markdown-table-scroll">
              <table>{children}</table>
            </div>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  ) : (
    <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-6 font-mono text-xs">
      {text}
    </pre>
  );
}

export function AttachmentDocumentDialog({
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
            <TextAttachmentPreview key={src} src={src} markdown={kind === "markdown"} />
          ))}
      </DialogPopup>
    </Dialog>
  );
}
