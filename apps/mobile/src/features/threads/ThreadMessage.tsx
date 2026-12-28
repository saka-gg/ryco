import {
  agentMessageFoldOf,
  type BrowserElementReference,
  browserElementReferenceKey,
  deriveDisplayedUserMessageContext,
  type FileReference,
  fileReferenceKey,
  formatBrowserElementLabel,
  formatBrowserElementTitle,
  formatFileReferenceLabel,
  formatFileReferenceTitle,
  type ParsedTerminalContextEntry,
} from "@ryco/client-runtime/state/composer";
import {
  canHtmlRenderSendFromMessage,
  EDIT_FROM_HERE_COPY,
  UNDO_FILE_CHANGES_COPY,
  readHtmlRenderAttachment,
  type HtmlRenderAttachment,
} from "@ryco/client-runtime/state/session";
import {
  isChatImageAttachment,
  THREAD_FORK_COPY,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ChatMessage,
  type ChatUnknownAttachment,
} from "@ryco/client-runtime/state/threads";
import {
  INTER_THREAD_COPY,
  startingIntegrationOf,
} from "@ryco/client-runtime/state/threads/interThreadMessage";
import type { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";
import { formatAttachmentBytes } from "@ryco/shared/attachmentPreview";
import { quoteCitationsToPlainText } from "@ryco/shared/quoteCitations";
import { useVideoPlayer, VideoView } from "expo-video";
import { useEvent } from "expo";
import { useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, View } from "react-native";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { CopyTextButton } from "../../components/CopyTextButton";
import { ReadAloudControls } from "../readAloud/ReadAloudControls";
import { readAloudMessageKey, readAloudSupported } from "../readAloud/readAloud";
import { MessageTextPreviewControl, readWholeMessageText } from "./MessageTextPreview";
import { openWebLink } from "../../lib/openWebLink";
import { useThemeColor } from "../../lib/useThemeColor";
import {
  hasNativeSelectableMarkdownText,
  SelectableMarkdownText,
} from "../../native/SelectableMarkdownText";
import { useNativeMarkdownTextStyle } from "../../native/useNativeMarkdownTextStyle";
import {
  ATTACHMENT_FILE_AUTO_LOAD_MAX_BYTES,
  type AttachmentFileReference,
} from "./attachmentFiles";
import { shareAttachment } from "./attachmentShare";
import { HtmlRenderCards } from "./HtmlRenderCards";
import { ThreadHtmlRender } from "./ThreadHtmlRender";
import type { TurnHtmlRender } from "./threadActivityFold";
import {
  DEFAULT_MEDIA_ASPECT_RATIO,
  IMAGE_ATTACHMENT_SLOT_WIDTH,
  imageAttachmentPreviewSize,
  isVideoFileAttachment,
  readAttachmentDimensions,
} from "./threadAttachmentModel";
import { useImageGallery } from "./ImageGalleryModal";
import { messageImageGallery } from "./messageImageGallery";
import { threadMessagePresentation } from "./threadPresentation";
import { useAttachmentFile } from "./useAttachmentFile";
import {
  AttachmentPreviewModal,
  canPreviewAttachment,
  type PreviewableAttachment,
} from "./AttachmentPreviewModal";

const sentTimeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function isChatFileAttachment(
  attachment: ChatFileAttachment | ChatImageAttachment | ChatUnknownAttachment,
): attachment is ChatFileAttachment {
  return attachment.type === "file";
}

/** Where an attachment of this message is read from: its machine's own connection. */
function attachmentReference(
  context: AttachmentMessageContext,
  attachment: ChatFileAttachment | ChatImageAttachment,
): AttachmentFileReference {
  return {
    environmentId: context.environmentId,
    threadId: context.threadId,
    messageId: context.messageId,
    attachmentId: attachment.id,
    name: attachment.name,
    sizeBytes: attachment.sizeBytes,
  };
}

interface AttachmentMessageContext {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
}

function shareAttachmentFile(reference: AttachmentFileReference): void {
  void shareAttachment(reference).catch(() =>
    Alert.alert("Could not share the file", "Ryco could not load it from the machine."),
  );
}

function ImageAttachment(props: {
  readonly attachment: ChatImageAttachment;
  readonly reference: AttachmentFileReference;
  readonly onOpen: () => void;
}) {
  const dimensions = readAttachmentDimensions(props.attachment);
  const file = useAttachmentFile({
    // The thread shows the machine's preview; the gallery opens the original.
    reference: { ...props.reference, preview: imageAttachmentPreviewSize(dimensions) },
    // The limit is on what the machine sends: the preview of a large photo loads by itself, an
    // original larger than it (a machine without previews) waits for a tap.
    auto: true,
    autoMaxBytes: ATTACHMENT_FILE_AUTO_LOAD_MAX_BYTES,
    rowRead: true,
    // A message this device is still sending shows its own copy.
    uri: props.attachment.previewUrl,
  });
  const slotStyle = dimensions
    ? { width: IMAGE_ATTACHMENT_SLOT_WIDTH, aspectRatio: dimensions.width / dimensions.height }
    : undefined;
  const slotClassName = dimensions ? "rounded-2xl bg-subtle" : "h-36 w-36 rounded-2xl bg-subtle";
  if (file.status !== "ready") {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          file.status === "failed"
            ? `${props.attachment.name} could not be loaded. Try again`
            : file.status === "idle"
              ? `Load ${props.attachment.name}`
              : `Loading ${props.attachment.name}`
        }
        disabled={file.status === "loading"}
        onPress={
          file.status === "failed" ? file.retry : file.status === "idle" ? file.load : undefined
        }
        style={slotStyle}
        className={`${slotClassName} items-center justify-center px-2 active:opacity-80`}
      >
        {file.status === "loading" ? (
          <ActivityIndicator />
        ) : (
          <Text className="text-center text-xs text-foreground-muted" numberOfLines={3}>
            {file.status === "failed" ? "Tap to retry" : `${props.attachment.name} · Tap to load`}
          </Text>
        )}
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={`${props.attachment.name}, open full screen`}
      onPress={props.onOpen}
      className="active:opacity-80"
    >
      <Image
        source={{ uri: file.uri }}
        style={slotStyle}
        className={slotClassName}
        resizeMode="cover"
        accessibilityLabel={props.attachment.name}
      />
    </Pressable>
  );
}

/**
 * A video or audio file of a message: played from its local copy, read over the
 * machine's connection by itself when small, on a tap when large.
 */
function MediaAttachmentGate(props: {
  readonly attachment: ChatFileAttachment;
  readonly reference: AttachmentFileReference;
  readonly kind: "video" | "audio";
  readonly children: (uri: string) => ReactNode;
}) {
  const file = useAttachmentFile({
    reference: props.reference,
    auto: props.attachment.sizeBytes <= ATTACHMENT_FILE_AUTO_LOAD_MAX_BYTES,
    rowRead: true,
    uri: props.attachment.previewUrl,
  });
  if (file.status === "ready") return props.children(file.uri);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        file.status === "failed"
          ? `${props.attachment.name} could not be loaded. Try again`
          : `Load ${props.attachment.name}`
      }
      disabled={file.status === "loading"}
      onPress={
        file.status === "failed" ? file.retry : file.status === "idle" ? file.load : undefined
      }
      className="min-h-16 w-full flex-row items-center justify-between gap-3 rounded-2xl bg-subtle px-3 py-2 active:opacity-80"
    >
      <View className="min-w-0 flex-1">
        <Text className="font-ryco-bold text-sm text-foreground" numberOfLines={1}>
          {props.attachment.name}
        </Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {formatAttachmentBytes(props.attachment.sizeBytes)} ·{" "}
          {file.status === "failed"
            ? "Tap to retry"
            : file.status === "loading"
              ? "Loading…"
              : `Tap to load the ${props.kind}`}
        </Text>
      </View>
      {file.status === "loading" ? <ActivityIndicator /> : null}
    </Pressable>
  );
}

function VideoAttachmentRow(props: {
  readonly attachment: ChatFileAttachment;
  readonly reference: AttachmentFileReference;
  readonly uri: string;
}) {
  const dimensions = readAttachmentDimensions(props.attachment);
  const aspectRatio = dimensions
    ? dimensions.width / dimensions.height
    : DEFAULT_MEDIA_ASPECT_RATIO;
  const player = useVideoPlayer({ uri: props.uri });
  return (
    <View className="w-full rounded-2xl bg-subtle">
      <View style={{ aspectRatio }} className="overflow-hidden rounded-2xl">
        <VideoView
          player={player}
          style={{ width: "100%", height: "100%" }}
          contentFit="contain"
          nativeControls
          accessibilityLabel={props.attachment.name}
        />
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${props.attachment.name}`}
        onPress={() => shareAttachmentFile(props.reference)}
        className="flex-row items-center justify-between px-3 py-2"
      >
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {props.attachment.mimeType} · {Math.ceil(props.attachment.sizeBytes / 1024)} KB
        </Text>
        <Text className="font-ryco-bold text-xs text-foreground">Share</Text>
      </Pressable>
    </View>
  );
}

function AudioAttachmentRow({
  attachment,
  reference,
  uri,
}: {
  readonly attachment: ChatFileAttachment;
  readonly reference: AttachmentFileReference;
  readonly uri: string;
}) {
  const player = useVideoPlayer({ uri }, (player) => {
    player.timeUpdateEventInterval = 0.5;
  });
  const playing = useEvent(player, "playingChange");
  const progress = useEvent(player, "timeUpdate");
  const status = useEvent(player, "statusChange");
  const isPlaying = playing?.isPlaying ?? player.playing;
  const seconds = Math.floor(progress?.currentTime ?? 0);
  return (
    <View className="w-full gap-2 rounded-2xl bg-subtle px-3 py-3">
      <Text className="font-ryco-bold text-sm text-foreground">{attachment.name}</Text>
      {status?.status === "error" ? (
        <Text className="text-xs text-foreground-muted">
          Audio could not be played. Use Share to open it in another app.
        </Text>
      ) : (
        <View className="flex-row items-center gap-4">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isPlaying ? "Pause audio" : "Play audio"}
            onPress={() => {
              if (isPlaying) player.pause();
              else {
                if (player.duration > 0 && player.currentTime >= player.duration)
                  player.currentTime = 0;
                player.play();
              }
            }}
            className="min-h-11 justify-center px-2"
          >
            <Text className="font-ryco-bold text-sm text-foreground">
              {isPlaying ? "Pause" : "Play"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Rewind 15 seconds"
            onPress={() => {
              player.currentTime = Math.max(0, player.currentTime - 15);
            }}
            className="min-h-11 justify-center px-2"
          >
            <Text className="text-sm text-foreground">−15s</Text>
          </Pressable>
          <Text className="text-xs text-foreground-muted">
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
          </Text>
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Share ${attachment.name}`}
        onPress={() => shareAttachmentFile(reference)}
        className="min-h-11 justify-center"
      >
        <Text className="text-xs text-foreground-muted">Share audio</Text>
      </Pressable>
    </View>
  );
}

/**
 * What a sent prompt carried besides its text: page elements picked in the
 * project browser and lines of workspace files (each with the user's note) and
 * terminal output, read back from the blocks the send wrote, the same way web
 * shows them.
 */
function SentMessageContexts(props: {
  readonly browserElements: ReadonlyArray<BrowserElementReference>;
  readonly fileReferences: ReadonlyArray<FileReference>;
  readonly terminalContexts: ReadonlyArray<ParsedTerminalContextEntry>;
  readonly spaced: boolean;
}) {
  const subtle = String(useThemeColor("--color-icon-subtle"));
  return (
    <View className={`gap-1.5 ${props.spaced ? "mt-2" : ""}`}>
      {props.browserElements.map((element) => (
        <View
          key={browserElementReferenceKey(element)}
          accessibilityRole="text"
          accessibilityLabel={
            element.comment
              ? `${formatBrowserElementTitle(element)}: ${element.comment}`
              : formatBrowserElementTitle(element)
          }
          className="gap-0.5"
        >
          <View className="flex-row items-center gap-1 self-start rounded-full bg-subtle px-2 py-1">
            <SymbolView name="globe" size={11} tintColor={subtle} type="monochrome" />
            <Text className="text-[11px] font-ryco-medium text-foreground-muted" numberOfLines={1}>
              {formatBrowserElementLabel(element)}
            </Text>
          </View>
          {element.comment ? (
            <Text className="pl-1 text-xs text-foreground-muted" numberOfLines={3}>
              {element.comment}
            </Text>
          ) : null}
        </View>
      ))}
      {props.fileReferences.map((reference) => (
        <View
          key={fileReferenceKey(reference)}
          accessibilityRole="text"
          accessibilityLabel={
            reference.comment
              ? `${formatFileReferenceTitle(reference)}: ${reference.comment}`
              : formatFileReferenceTitle(reference)
          }
          className="gap-0.5"
        >
          <View className="flex-row items-center gap-1 self-start rounded-full bg-subtle px-2 py-1">
            <SymbolView name="doc.text" size={11} tintColor={subtle} type="monochrome" />
            <Text className="text-[11px] font-ryco-medium text-foreground-muted" numberOfLines={1}>
              {formatFileReferenceLabel(reference)}
            </Text>
          </View>
          {reference.comment ? (
            <Text className="pl-1 text-xs text-foreground-muted" numberOfLines={3}>
              {reference.comment}
            </Text>
          ) : null}
        </View>
      ))}
      {props.terminalContexts.map((context) => (
        <View
          key={context.header}
          accessibilityRole="text"
          accessibilityLabel={context.header}
          className="flex-row items-center gap-1 self-start rounded-full bg-subtle px-2 py-1"
        >
          <SymbolView name="terminal" size={11} tintColor={subtle} type="monochrome" />
          <Text className="text-[11px] font-ryco-medium text-foreground-muted" numberOfLines={1}>
            {context.header}
          </Text>
        </View>
      ))}
    </View>
  );
}

export function ThreadMessage(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly message: ChatMessage;
  /** On a turn's settled reply: the pages the turn published, listed at its foot. */
  readonly turnHtmlRenders?: ReadonlyArray<TurnHtmlRender> | undefined;
  /**
   * Present only on a reply that can be forked (the terminal reply of a completed turn, on a
   * thread whose node can fork right now). An explicit footer button rather than a long press,
   * which would fight the reply's text selection.
   */
  readonly onForkFromHere?: (() => void) | undefined;
  /** Present only on a sent message the thread can be rewound to before, right now. */
  readonly onEditFromHere?: (() => void) | undefined;
  /** Present only on a reply whose turn's file changes can be undone right now. */
  readonly onUndoFileChanges?: (() => void) | undefined;
  /** A send of this device the node has not echoed yet: dimmed, and "Sending…" for its time. */
  readonly pending?: boolean | undefined;
}) {
  const isUser = props.message.role === "user";
  // A delegated result or another agent's message reads as one line until opened.
  const agentFold = agentMessageFoldOf(props.message);
  const startedBy = startingIntegrationOf(props.message);
  const [agentFoldOpen, setAgentFoldOpen] = useState(false);
  const sentAt = isUser ? Date.parse(props.message.createdAt) : Number.NaN;
  const sentLabel = Number.isFinite(sentAt) ? sentTimeFormatter.format(sentAt) : null;
  const presentation = threadMessagePresentation(isUser ? "user" : "assistant");
  const metadataColor = useThemeColor("--color-foreground-tertiary");
  const markdownStyle = useNativeMarkdownTextStyle();
  // A sent prompt's context blocks show as chips, not as raw text, and its
  // quotes read as plain quoted lines; copying keeps the text as sent.
  const sentContexts = isUser ? deriveDisplayedUserMessageContext(props.message.text) : null;
  const sentContextCount =
    (sentContexts?.browserElements.length ?? 0) +
    (sentContexts?.fileReferences.length ?? 0) +
    (sentContexts?.contexts.length ?? 0);
  const text =
    (sentContexts ? quoteCitationsToPlainText(sentContexts.visibleText) : props.message.text) ||
    (props.message.streaming ? "…" : "");
  const attachments = props.message.attachments ?? [];
  const attachmentContext: AttachmentMessageContext = {
    environmentId: props.environmentId,
    threadId: props.threadId,
    messageId: props.message.id,
  };
  const galleryImages = messageImageGallery(attachmentContext, props.message.attachments);
  const gallery = useImageGallery();
  // A PDF, Markdown or text file opens in place; anything else goes to the share sheet.
  const [previewing, setPreviewing] = useState<PreviewableAttachment | null>(null);
  const hasVideoPlaybackSource = (
    attachment: ChatFileAttachment | ChatImageAttachment | ChatUnknownAttachment,
  ): attachment is ChatFileAttachment => isVideoFileAttachment(attachment);
  const videoAttachments = attachments.filter(hasVideoPlaybackSource);
  const hasAudioPlaybackSource = (
    attachment: ChatFileAttachment | ChatImageAttachment | ChatUnknownAttachment,
  ): attachment is ChatFileAttachment =>
    isChatFileAttachment(attachment) && attachment.mimeType.toLowerCase().startsWith("audio/");
  const audioAttachments = attachments.filter(hasAudioPlaybackSource);
  // An agent's HTML render shows as the page itself. Only assistant messages
  // carry them; on any other message the file keeps its ordinary row. The
  // metadata is validated once per message rather than on each re-render:
  // its thumbnails can run to tens of kilobytes, and the feed re-renders its
  // rows as a reply streams.
  const htmlRenders = useMemo<ReadonlyArray<HtmlRenderAttachment>>(
    () =>
      isUser
        ? []
        : (props.message.attachments ?? []).flatMap((attachment) => {
            const render = readHtmlRenderAttachment(attachment);
            return render === undefined ? [] : [render];
          }),
    [isUser, props.message.attachments],
  );
  const htmlRenderFiles = new Set<unknown>(htmlRenders.map((render) => render.attachment));
  const stripAttachments = attachments.filter(
    (attachment) =>
      !hasVideoPlaybackSource(attachment) &&
      !hasAudioPlaybackSource(attachment) &&
      !htmlRenderFiles.has(attachment),
  );
  // Attachment deliveries carry a placeholder " " body, which would render as
  // a blank line above the attachment.
  const showText = text.trim().length > 0 || (attachments.length === 0 && sentContextCount === 0);
  // A settled reply with words in it can be read aloud, where this build can speak.
  const canReadAloud =
    props.message.role === "assistant" &&
    !props.message.streaming &&
    props.message.text.trim().length > 0 &&
    readAloudSupported();

  if (agentFold && !agentFoldOpen) {
    return (
      <View className="items-end px-4 py-2">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: false }}
          accessibilityLabel={`${agentFold.label}${agentFold.summary ? `: ${agentFold.summary}` : ""}`}
          onPress={() => setAgentFoldOpen(true)}
          className="max-w-[88%] flex-row items-center gap-2 rounded-2xl bg-subtle px-3 py-2 active:opacity-70"
        >
          <Text className="text-xs font-ryco-medium text-foreground-muted">{agentFold.label}</Text>
          {agentFold.summary ? (
            <Text className="shrink text-xs text-foreground-tertiary" numberOfLines={1}>
              {agentFold.summary}
            </Text>
          ) : null}
          <SymbolView
            name="chevron.down"
            size={10}
            tintColor={metadataColor as string}
            type="monochrome"
          />
        </Pressable>
      </View>
    );
  }

  return (
    <View className={`px-4 py-2 ${isUser ? "items-end" : "items-start"}`}>
      {agentFold ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: true }}
          onPress={() => setAgentFoldOpen(false)}
          className="mb-1 flex-row items-center gap-1 active:opacity-70"
        >
          <Text className="text-2xs font-ryco-medium text-foreground-muted">{agentFold.label}</Text>
          <SymbolView
            name="chevron.up"
            size={10}
            tintColor={metadataColor as string}
            type="monochrome"
          />
        </Pressable>
      ) : null}
      {startedBy ? (
        <Text
          className="mb-1 max-w-[88%] pr-1 text-2xs font-ryco-medium text-foreground-muted"
          numberOfLines={1}
        >
          {INTER_THREAD_COPY.startedBy} {startedBy.name}
        </Text>
      ) : null}
      <View
        className={
          isUser
            ? `max-w-[88%] rounded-[20px] px-4 py-3 ${presentation.bubbleClassName}${props.pending ? " opacity-60" : ""}`
            : "w-full px-1 py-1"
        }
      >
        {isUser && props.message.dispatchMode === "steer" ? (
          <Text className="mb-1 text-2xs font-ryco-bold uppercase tracking-wide text-foreground-muted">
            Steered
          </Text>
        ) : null}
        {!showText ? null : isUser || !hasNativeSelectableMarkdownText() ? (
          <Text
            selectable
            className={`font-sans text-base leading-normal ${presentation.textClassName}`}
          >
            {text}
          </Text>
        ) : (
          <SelectableMarkdownText
            markdown={text}
            textStyle={markdownStyle}
            preserveSoftBreaks
            marginTop={0}
            marginBottom={0}
            // An agent's message can link to anything; only web links leave the app,
            // as on the pull request screens (`isWebLink`).
            onLinkPress={openWebLink}
          />
        )}
        {props.message.textPreview ? (
          <MessageTextPreviewControl
            environmentId={props.environmentId}
            threadId={props.threadId}
            message={props.message}
            fullLength={props.message.textPreview.fullLength}
          />
        ) : null}
        {sentContexts && sentContextCount > 0 ? (
          <SentMessageContexts
            browserElements={sentContexts.browserElements}
            fileReferences={sentContexts.fileReferences}
            terminalContexts={sentContexts.contexts}
            spaced={showText}
          />
        ) : null}
        {htmlRenders.length > 0 ? (
          <View className={`w-full gap-2 ${showText ? "mt-2" : ""}`}>
            {htmlRenders.map(({ attachment, htmlRender }) => (
              <ThreadHtmlRender
                key={attachment.id}
                environmentId={props.environmentId}
                threadId={props.threadId}
                messageId={props.message.id}
                attachment={attachment}
                htmlRender={htmlRender}
                canSendMessages={canHtmlRenderSendFromMessage(props.message, attachment)}
              />
            ))}
          </View>
        ) : null}
        {audioAttachments.length > 0 ? (
          <View className="mt-2 w-full gap-2">
            {audioAttachments.map((attachment) => {
              const reference = attachmentReference(attachmentContext, attachment);
              return (
                <MediaAttachmentGate
                  key={attachment.id}
                  attachment={attachment}
                  reference={reference}
                  kind="audio"
                >
                  {(uri) => (
                    <AudioAttachmentRow attachment={attachment} reference={reference} uri={uri} />
                  )}
                </MediaAttachmentGate>
              );
            })}
          </View>
        ) : null}
        {videoAttachments.length > 0 ? (
          <View className="mt-2 w-full gap-2">
            {videoAttachments.map((attachment) => {
              const reference = attachmentReference(attachmentContext, attachment);
              return (
                <MediaAttachmentGate
                  key={attachment.id}
                  attachment={attachment}
                  reference={reference}
                  kind="video"
                >
                  {(uri) => (
                    <VideoAttachmentRow attachment={attachment} reference={reference} uri={uri} />
                  )}
                </MediaAttachmentGate>
              );
            })}
          </View>
        ) : null}
        {gallery.modal}
        {stripAttachments.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mt-2 grow-0">
            <View className="flex-row gap-2">
              {stripAttachments.map((attachment) =>
                isChatImageAttachment(attachment) ? (
                  <ImageAttachment
                    key={attachment.id}
                    attachment={attachment}
                    reference={attachmentReference(attachmentContext, attachment)}
                    onOpen={() =>
                      gallery.open(
                        galleryImages,
                        galleryImages.findIndex((image) => image.id === attachment.id),
                      )
                    }
                  />
                ) : isChatFileAttachment(attachment) ? (
                  <Pressable
                    key={attachment.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Open ${attachment.name}`}
                    onPress={() =>
                      canPreviewAttachment(attachment)
                        ? setPreviewing({
                            environmentId: props.environmentId,
                            threadId: props.threadId,
                            messageId: props.message.id,
                            attachmentId: attachment.id,
                            name: attachment.name,
                            mimeType: attachment.mimeType,
                            sizeBytes: attachment.sizeBytes,
                          })
                        : shareAttachmentFile(attachmentReference(attachmentContext, attachment))
                    }
                    className="min-h-20 w-44 justify-center rounded-2xl bg-subtle px-3 py-2"
                  >
                    <Text className="font-ryco-bold text-sm text-foreground" numberOfLines={2}>
                      {attachment.name}
                    </Text>
                    <Text className="mt-1 text-xs text-foreground-muted" numberOfLines={1}>
                      {attachment.mimeType} · {Math.ceil(attachment.sizeBytes / 1024)} KB · Tap to
                      open
                    </Text>
                  </Pressable>
                ) : (
                  <View
                    key={attachment.id ?? attachment.type}
                    className="min-h-20 w-44 justify-center rounded-2xl bg-subtle px-3 py-2"
                  >
                    <Text className="font-ryco-bold text-sm text-foreground" numberOfLines={2}>
                      {attachment.name ?? attachment.type}
                    </Text>
                    <Text className="mt-1 text-xs text-foreground-muted" numberOfLines={1}>
                      {attachment.mimeType ?? "file"} ·{" "}
                      {attachment.sizeBytes !== undefined
                        ? Math.ceil(attachment.sizeBytes / 1024)
                        : 0}{" "}
                      KB
                    </Text>
                  </View>
                ),
              )}
            </View>
          </ScrollView>
        ) : null}
        {previewing ? (
          <AttachmentPreviewModal attachment={previewing} onClose={() => setPreviewing(null)} />
        ) : null}
        {!isUser && props.turnHtmlRenders !== undefined && props.turnHtmlRenders.length > 0 ? (
          <HtmlRenderCards
            environmentId={props.environmentId}
            threadId={props.threadId}
            renders={props.turnHtmlRenders}
          />
        ) : null}
      </View>
      {isUser ? (
        <View className="mt-1 max-w-[88%] flex-row items-center gap-1 pr-1">
          {props.pending ? (
            <Text className="shrink text-2xs text-foreground-tertiary">Sending…</Text>
          ) : sentLabel ? (
            <Text
              accessibilityLabel={`Sent ${sentLabel}`}
              className="shrink text-2xs text-foreground-tertiary"
            >
              {sentLabel}
            </Text>
          ) : null}
          {props.message.text ? (
            <CopyTextButton
              accessibilityLabel="Copy message"
              text={props.message.text}
              // A preview copies its whole text, read first.
              readText={
                props.message.textPreview
                  ? () =>
                      readWholeMessageText({
                        environmentId: props.environmentId,
                        threadId: props.threadId,
                        message: props.message,
                      })
                  : undefined
              }
              tintColor={metadataColor}
              iconSize={12}
              buttonSize={28}
            />
          ) : null}
          {props.onEditFromHere ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={EDIT_FROM_HERE_COPY.action}
              hitSlop={8}
              onPress={props.onEditFromHere}
              className="h-7 w-7 items-center justify-center rounded-full active:bg-subtle"
            >
              <SymbolView
                name="arrow.uturn.backward"
                size={12}
                tintColor={metadataColor}
                type="monochrome"
              />
            </Pressable>
          ) : null}
        </View>
      ) : props.message.role === "assistant" &&
        (props.onForkFromHere || props.onUndoFileChanges || canReadAloud) ? (
        <View className="mt-1 flex-row items-center pl-1">
          {canReadAloud ? (
            <ReadAloudControls
              readAloudKey={readAloudMessageKey(
                props.environmentId,
                props.threadId,
                props.message.id,
              )}
              markdown={props.message.text}
              readText={
                props.message.textPreview
                  ? () =>
                      readWholeMessageText({
                        environmentId: props.environmentId,
                        threadId: props.threadId,
                        message: props.message,
                      })
                  : undefined
              }
              tintColor={metadataColor}
            />
          ) : null}
          {props.onForkFromHere ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={THREAD_FORK_COPY.action}
              hitSlop={8}
              onPress={props.onForkFromHere}
              className="h-7 flex-row items-center gap-1 rounded-full px-2 active:bg-subtle"
            >
              <SymbolView
                name="arrow.triangle.branch"
                size={12}
                tintColor={metadataColor}
                type="monochrome"
              />
              <Text className="text-2xs font-ryco-medium text-foreground-tertiary">
                {THREAD_FORK_COPY.action}
              </Text>
            </Pressable>
          ) : null}
          {props.onUndoFileChanges ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={UNDO_FILE_CHANGES_COPY.action}
              hitSlop={8}
              onPress={props.onUndoFileChanges}
              className="h-7 flex-row items-center gap-1 rounded-full px-2 active:bg-subtle"
            >
              <SymbolView
                name="arrow.uturn.backward"
                size={12}
                tintColor={metadataColor}
                type="monochrome"
              />
              <Text className="text-2xs font-ryco-medium text-foreground-tertiary">
                {UNDO_FILE_CHANGES_COPY.action}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
