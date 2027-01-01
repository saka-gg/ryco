// FILE: ComposerTray.tsx
// Purpose: What goes out with the message, above its text: pictures, files, references, and what
//          the text answers. The tray opens with its first item and folds away with its last.
// Layer: Composer
// Exports: ComposerTray

import {
  isPastedTextAttachment,
  type ComposerReferenceDraft,
} from "@ryco/client-runtime/state/composer";
import type { ComposerSourceControlContext } from "@ryco/contracts";
import {
  CircleAlertIcon,
  ClipboardPasteIcon,
  CornerDownRightIcon,
  FileIcon,
  FileTextIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import type { ComposerImageAttachment } from "../../composerDraftStore";
import type { ChatFileUploadRecord, ChatFileUploadStatus } from "../../composerFileUpload";
import { describeComposerFileUpload } from "../../composerFileUploadState";
import { AttachmentPreviewButton } from "../chat/AttachmentDocumentPreview";
import { formatAttachmentBytes } from "../chat/attachmentPreview";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { ComposerReferenceChip } from "../chat/FileReferenceChip";
import { SourceControlContextChip } from "../chat/SourceControlContextChip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { aimAnswer, useAnswerTarget } from "./answerTarget";
import { Flip } from "./Flip";
import { Morph } from "./Morph";
import { Ring } from "./Ring";

export function ComposerTray(props: {
  /** The thread whose question the text may answer; null for a draft. */
  readonly threadKey: string | null;
  readonly leading: ReactNode;
  readonly sourceControlContexts: ReadonlyArray<ComposerSourceControlContext>;
  readonly onRemoveSourceControlContext: (id: string) => void;
  readonly references: ReadonlyArray<ComposerReferenceDraft>;
  readonly onRemoveReference: (id: string) => void;
  readonly theme: "light" | "dark";
  readonly attachments: ComposerImageAttachment[];
  readonly notSaved: ReadonlySet<string>;
  readonly uploads: ReadonlyMap<string, ChatFileUploadRecord>;
  readonly onExpandImage: (preview: ExpandedImagePreview) => void;
  readonly onRemove: (id: string) => void;
  readonly onRetry: (id: string) => void;
  readonly onReattach: (id: string) => void;
}) {
  const { threadKey, attachments, sourceControlContexts, references } = props;
  const target = useAnswerTarget(threadKey);
  const ids = [
    ...(target ? [`answer:${target.askId}`] : []),
    ...(props.leading ? ["leading"] : []),
    ...sourceControlContexts.map((context) => `context:${context.id}`),
    ...references.map((reference) => `reference:${reference.id}`),
    ...attachments.map((attachment) => `attachment:${attachment.id}`),
  ];
  const key = ids.join("\n");
  const filled = ids.length > 0;
  return (
    <Morph
      className="composer-tray-box"
      shown={filled ? "tray" : null}
      sizeKey={key}
      items={
        filled
          ? [
              {
                id: "tray",
                node: (
                  <Flip axis="left" flipKey={key} className="composer-tray">
                    {attachments.map((attachment) =>
                      attachment.type === "file" ? (
                        <FileTile
                          key={attachment.id}
                          file={attachment}
                          status={props.uploads.get(attachment.id)?.status}
                          onRemove={props.onRemove}
                          onRetry={props.onRetry}
                          onReattach={props.onReattach}
                        />
                      ) : (
                        <PictureTile
                          key={attachment.id}
                          picture={attachment}
                          status={props.uploads.get(attachment.id)?.status}
                          notSaved={props.notSaved.has(attachment.id)}
                          onExpand={(from) => {
                            const preview = buildExpandedImagePreview(attachments, attachment.id);
                            if (preview) props.onExpandImage({ ...preview, from });
                          }}
                          onRemove={props.onRemove}
                        />
                      ),
                    )}
                    {props.leading ? (
                      <span className="composer-ref" data-flip="leading">
                        {props.leading}
                      </span>
                    ) : null}
                    {sourceControlContexts.map((context) => (
                      <span
                        key={context.id}
                        className="composer-ref"
                        data-flip={`context:${context.id}`}
                      >
                        <SourceControlContextChip
                          context={context}
                          onRemove={props.onRemoveSourceControlContext}
                        />
                      </span>
                    ))}
                    {references.map((reference) => (
                      <span
                        key={reference.id}
                        className="composer-ref"
                        data-flip={`reference:${reference.id}`}
                      >
                        <ComposerReferenceChip
                          reference={reference}
                          theme={props.theme}
                          onRemove={() => props.onRemoveReference(reference.id)}
                        />
                      </span>
                    ))}
                    {target && threadKey ? (
                      <span className="composer-ref" data-flip={`answer:${target.askId}`}>
                        <span data-composer-answers={target.askId}>
                          <CornerDownRightIcon aria-hidden />
                          <span className="truncate">Answer: {target.question}</span>
                          <button
                            type="button"
                            aria-label="Write a message instead"
                            onClick={() => aimAnswer(threadKey, null)}
                          >
                            <XIcon aria-hidden />
                          </button>
                        </span>
                      </span>
                    ) : null}
                  </Flip>
                ),
              },
            ]
          : []
      }
    />
  );
}

function PictureTile(props: {
  readonly picture: ComposerImageAttachment;
  readonly status: ChatFileUploadStatus | undefined;
  readonly notSaved: boolean;
  readonly onExpand: (from: HTMLElement) => void;
  readonly onRemove: (id: string) => void;
}) {
  const { picture, status } = props;
  const [painted, setPainted] = useState(false);
  const uploading = status?.kind === "uploading" || status?.kind === "pending";
  return (
    <div
      className="composer-tile"
      data-kind="picture"
      data-ready={painted && !uploading}
      data-flip={`attachment:${picture.id}`}
    >
      {picture.previewUrl ? (
        <button
          type="button"
          aria-label={`Preview ${picture.name}`}
          onClick={(event) => props.onExpand(event.currentTarget)}
        >
          <img src={picture.previewUrl} alt={picture.name} onLoad={() => setPainted(true)} />
        </button>
      ) : (
        <span className="grid size-full place-items-center px-1 text-center text-[10px] text-muted-foreground">
          {picture.name}
        </span>
      )}
      {uploading ? <Ring value={status.kind === "uploading" ? (status.progress ?? 0) : 0} /> : null}
      {props.notSaved ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span role="img" aria-label="Draft attachment may not persist" data-not-saved>
                <CircleAlertIcon aria-hidden />
              </span>
            }
          />
          <TooltipPopup side="top" className="max-w-64 whitespace-normal leading-tight">
            Draft attachment could not be saved locally and may be lost on navigation.
          </TooltipPopup>
        </Tooltip>
      ) : null}
      <RemoveTile name={picture.name} onRemove={() => props.onRemove(picture.id)} />
    </div>
  );
}

function FileTile(props: {
  readonly file: ComposerImageAttachment;
  readonly status: ChatFileUploadStatus | undefined;
  readonly onRemove: (id: string) => void;
  readonly onRetry: (id: string) => void;
  readonly onReattach: (id: string) => void;
}) {
  const { file, status } = props;
  const state = describeComposerFileUpload(file, status, Date.now());
  const progress = status?.kind === "uploading" ? (status.progress ?? null) : null;
  const pasted = isPastedTextAttachment(file);
  const Icon = pasted
    ? ClipboardPasteIcon
    : file.mimeType.startsWith("text/")
      ? FileTextIcon
      : FileIcon;
  return (
    <div
      className="composer-tile"
      data-kind="file"
      data-composer-file-state={state}
      data-flip={`attachment:${file.id}`}
    >
      {state === "uploading" ? <Ring value={progress ?? 0} /> : <Icon aria-hidden />}
      <span className="min-w-0">
        <span className="block truncate">{file.name}</span>
        {state === "reattach" ? (
          <small className="t-warn">
            <button
              type="button"
              aria-label={`Attach ${file.name} again`}
              onClick={() => props.onReattach(file.id)}
            >
              Attach again to send
            </button>
          </small>
        ) : status?.kind === "failed" ? (
          <small className="t-bad" title={status.message}>
            <span className="truncate" aria-label={status.message}>
              {status.label ?? "Upload failed"}
            </span>
            <button
              type="button"
              aria-label={`Retry uploading ${file.name}`}
              onClick={() => props.onRetry(file.id)}
            >
              Retry
            </button>
          </small>
        ) : (
          <small>
            {state === "uploading"
              ? `Uploading${progress === null ? "…" : ` ${Math.round(progress * 100)}%`}`
              : `${pasted ? "Pasted text · " : ""}${formatAttachmentBytes(file.sizeBytes)}`}
          </small>
        )}
      </span>
      <AttachmentPreviewButton attachment={file} />
      <RemoveTile name={file.name} onRemove={() => props.onRemove(file.id)} />
    </div>
  );
}

function RemoveTile(props: { readonly name: string; readonly onRemove: () => void }) {
  return (
    <button
      type="button"
      className="composer-tile-remove"
      aria-label={`Remove ${props.name}`}
      onClick={props.onRemove}
    >
      <XIcon aria-hidden />
    </button>
  );
}
