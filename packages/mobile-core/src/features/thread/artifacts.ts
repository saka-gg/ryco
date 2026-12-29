import {
  createEarlierArtifactReads,
  deriveThreadArtifacts,
  earlierArtifactReadIdentity,
  type EarlierArtifactMessages,
  type ThreadArtifact,
  type ThreadArtifactSource,
} from "@ryco/client-runtime/state/session";
import type { ChatMessage } from "@ryco/client-runtime/state/threads";
import { formatAttachmentBytes } from "@ryco/shared/attachmentPreview";
import { defaultHtmlRenderTheme } from "@ryco/shared/htmlRender";

import type { TopicSource } from "../../bridge/implement.ts";
import { derived, subscribeAll } from "../../bridge/source.ts";
import type { threadContract, ThreadParams, WireArtifact } from "./contract.ts";
import {
  buildHtmlRenderDocument,
  parseHtmlRenderBridgeMessage,
} from "./model/htmlRenderDocument.ts";
import {
  acquireHtmlRenderSource,
  htmlRenderSourceKey,
  type HtmlRenderSourceRequest,
} from "./model/htmlRenderSource.ts";
import { createThreadReader, type ThreadReader } from "./reader.ts";
import type { ThreadServices } from "./services.ts";
import { threadTexts, type ThreadTexts } from "./texts.ts";
import { wireAttachment } from "./timelineRows.ts";

type ArtifactsTopic = (typeof threadContract)["topics"]["artifacts"];

/** What was read of one chat's artifacts further back than the messages held. */
export interface ArtifactRead {
  /** Where the messages held begin: another place starts over. */
  readonly identity: string;
  readonly read: EarlierArtifactMessages | null;
  readonly loading: boolean;
  readonly failed: boolean;
}

const NO_MESSAGES: ReadonlyArray<ChatMessage> = [];
const NO_EARLIER: ReadonlyArray<ThreadArtifactSource> = [];
const reads = createEarlierArtifactReads();

function readState(services: ThreadServices, reader: ThreadReader) {
  const view = reader.read();
  const history = view.environmentState?.threadHistoryByThreadId?.[reader.threadId]?.messages;
  const startCursor =
    view.liveDetailLoaded && history?.hasMoreBefore ? (history.oldestCursor ?? null) : null;
  const identity = earlierArtifactReadIdentity(reader.environmentId, reader.threadId, startCursor);
  const stored = services.overlays.artifacts.get(reader.key);
  const state: ArtifactRead =
    stored?.identity === identity
      ? stored
      : { identity, read: reads.cached(identity), loading: false, failed: false };
  return { view, state, startCursor };
}

/** Reads the next artifacts further back. The first read starts by itself, the others on request. */
export function readOlderArtifacts(
  services: ThreadServices,
  reader: ThreadReader,
  asked: boolean,
): void {
  const { state, startCursor } = readState(services, reader);
  const { identity, read } = state;
  const cursor = read ? read.cursor : startCursor;
  if (identity === "" || cursor === null || state.loading) return;
  if (!asked && (read !== null || state.failed)) return;
  const { artifacts } = services.overlays;
  artifacts.set(reader.key, { identity, read, loading: true, failed: false });
  const settle = (next: ArtifactRead) => {
    if (artifacts.get(reader.key)?.identity === identity) artifacts.set(reader.key, next);
  };
  reads
    .readFrom({
      identity,
      threadId: reader.threadId,
      read,
      cursor,
      readPage: () => services.readApi(reader.environmentId)?.orchestration.getThreadHistoryPage,
    })
    .then(
      (next) => settle({ identity, read: next, loading: false, failed: false }),
      () => settle({ identity, read, loading: false, failed: true }),
    );
}

/** An artifact's message that was read further back, for the commands that read its file. */
export const earlierArtifactMessage = (
  services: ThreadServices,
  reader: ThreadReader,
  messageId: string,
) =>
  services.overlays.artifacts
    .get(reader.key)
    ?.read?.messages.find((message) => message.id === messageId);

/** The base64 of a `data:` picture. */
const pictureOf = (url: string | undefined) => url?.slice(url.indexOf(",") + 1) ?? null;

function wireArtifact(artifact: ThreadArtifact, t: ThreadTexts): WireArtifact {
  const attachment = wireAttachment(artifact.attachment);
  const thumbnails = artifact.kind === "page" ? artifact.htmlRender.thumbnails : undefined;
  return {
    id: artifact.key,
    messageId: artifact.messageId,
    title: attachment.name,
    detail: [
      ...(artifact.handoff === null ? [] : [t("artifacts.handedOver")]),
      ...(artifact.kind === "page" ? [t("artifacts.page")] : []),
      formatAttachmentBytes(attachment.sizeBytes),
    ].join(" · "),
    moreLabel: t("artifacts.more", { name: attachment.name }),
    darkThumbnail: pictureOf(thumbnails?.dark ?? thumbnails?.light),
    lightThumbnail: pictureOf(thumbnails?.light ?? thumbnails?.dark),
    attachment,
  };
}

export function artifactsTopic(
  services: ThreadServices,
  params: ThreadParams,
): TopicSource<ArtifactsTopic> {
  const reader = createThreadReader(services, params);
  const wire = derived(
    (input: {
      readonly messages: ReadonlyArray<ThreadArtifactSource>;
      readonly earlier: ReadonlyArray<ThreadArtifactSource>;
      readonly t: ThreadTexts;
    }) =>
      deriveThreadArtifacts(input.messages, input.earlier).map((artifact) =>
        wireArtifact(artifact, input.t),
      ),
  );
  return {
    read: () => {
      const { view, state } = readState(services, reader);
      const { loading, failed } = state;
      const t = threadTexts.read();
      return {
        state: {
          emptyLabel: loading ? t("artifacts.loading") : t("artifacts.empty"),
          older: {
            available: state.identity !== "" && (state.read === null || state.read.cursor !== null),
            loading,
            failed,
            label: t(
              loading ? "artifacts.loading" : failed ? "artifacts.failed" : "artifacts.older",
            ),
          },
        },
        lists: {
          artifacts: wire({
            messages: view.chrome?.messages ?? NO_MESSAGES,
            earlier: state.read?.messages ?? NO_EARLIER,
            t,
          }),
        },
      };
    },
    subscribe: (onChange) => {
      const release = reader.retain(false);
      const stop = subscribeAll([reader.subscribe, services.overlays.artifacts.subscribe], () => {
        readOlderArtifacts(services, reader, false);
        onChange();
      });
      const stopTexts = threadTexts.subscribe(onChange);
      readOlderArtifacts(services, reader, false);
      return () => {
        stop();
        stopTexts();
        release();
      };
    },
  };
}

/** The document an agent's page is shown in (`htmlRenderDocument.ts` says what it keeps out). */
export async function readPageDocument(
  environmentId: string,
  read: Omit<HtmlRenderSourceRequest, "key">,
  title: string,
  dark: boolean,
): Promise<string> {
  const source = acquireHtmlRenderSource({
    ...read,
    key: htmlRenderSourceKey(environmentId, read.reference),
  });
  try {
    return buildHtmlRenderDocument({
      html: await source.promise,
      title,
      theme: defaultHtmlRenderTheme(dark ? "dark" : "light"),
      zoomable: true,
    });
  } finally {
    source.release();
  }
}

/** A page may say anything here: only a well-formed request for a web address is one. */
export function pageLinkOf(message: string): string | null {
  const read = parseHtmlRenderBridgeMessage(message);
  return read?.kind === "open-link" ? read.url : null;
}
