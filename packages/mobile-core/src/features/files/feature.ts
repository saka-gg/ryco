import { i18n, type Translator } from "@ryco/client-runtime/i18n";
import { mobileFilesMessages } from "@ryco/client-runtime/i18n/messages/mobileFiles";
import { readWorkspaceFileBytesFromTransport } from "@ryco/client-runtime/rpc/workspaceFileRead";
import { serializeComposerMentionPath } from "@ryco/client-runtime/state/composer";
import {
  WORKSPACE_FILE_BINARY_PREVIEW_MAX_BYTES,
  WORKSPACE_FILE_PREVIEW_MAX_BYTES,
  classifyWorkspaceFilePath,
  classifyWorkspaceFileReadError,
  resolveWorkspaceRelativePath,
  routeFilePathParam,
  routeLineParam,
  workspaceFileBasename,
} from "@ryco/client-runtime/state/files";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { displayProjectPath } from "@ryco/shared/projectPaths";
import { bytesToBase64 } from "@ryco/shared/voicePcm";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import { registerEnvironmentDevicePurge } from "../../persistence/environmentDevicePurge.ts";
import type { PhoneCore } from "../../runtime.ts";
import { unstartedChatRef } from "../composer/unstartedChats.ts";
import { browserRows, createFolders } from "./browser.ts";
import { filesContract } from "./contract.ts";
import { fileLanguage, folderOf, isDocumentPath, otherFileFailure, textBytes } from "./model.ts";
import { createOpenFiles, type OpenFile } from "./openFiles.ts";
import { createPlaces, type FilesPlace, type FilesScopeParams } from "./places.ts";

export type FilesT = Translator<typeof mobileFilesMessages.source>;
type Topics = (typeof filesContract)["topics"];
type Content = Topics["file"]["state"]["Type"]["content"];

/** More than this is not sent through the bridge as one answer. */
const MAX_BYTES = 16 * 1024 * 1024;

const bytesFailure = failureOf(filesContract.commands.bytes);

/** A path as a link or an agent writes it, inside the folder; null outside it. */
function pathInside(place: FilesPlace, path: string): string | null {
  return resolveWorkspaceRelativePath(path, place.cwd) ?? routeFilePathParam(path);
}

/** A limit in the unit people know. */
const sizeOf = (bytes: number) =>
  bytes < 1024 * 1024 ? `${bytes / 1024} KB` : `${bytes / 1024 / 1024} MB`;

/** `limit` is what the machine sends at most of such a file. */
function failureMessage(t: FilesT, error: string, limit = WORKSPACE_FILE_PREVIEW_MAX_BYTES) {
  const message = (title: string, detail: string, retry: string | null) => ({
    kind: "message" as const,
    message: { title, detail, retry },
  });
  switch (classifyWorkspaceFileReadError(error)) {
    case "oversized":
      return message(t("files.tooLarge"), t("files.tooLargeDetail", { size: sizeOf(limit) }), null);
    case "binary":
    case "encoding":
    case "unsupported-image":
    case "not-file":
      return message(t("files.binary"), t("files.binaryDetail"), null);
    case "missing":
      return message(t("files.missing"), t("files.missingDetail"), t("files.retry"));
    case "error":
      break;
  }
  switch (otherFileFailure(error)) {
    case "loop":
      return message(t("files.loop"), t("files.loopDetail"), t("files.retry"));
    case "outside":
      return message(t("files.outside"), t("files.outsideDetail"), null);
    case "denied":
      return message(t("files.denied"), t("files.deniedDetail"), t("files.retry"));
    case "binary":
      return message(t("files.binary"), t("files.binaryDetail"), null);
    case "other":
      return message(t("files.fileFailed"), t("projects.failed"), t("files.retry"));
  }
}

function textContent(t: FilesT, path: string, line: string | null, file: OpenFile): Content {
  if (file.data === null) {
    return file.error === null ? { kind: "loading" } : failureMessage(t, file.error);
  }
  if (file.data.contents === "") {
    const message = {
      title: t("files.emptyFile"),
      detail: t("files.emptyFileDetail"),
      retry: null,
    };
    return { kind: "message", message };
  }
  const asked = line === null ? null : routeLineParam(line);
  return {
    kind: "text",
    language: fileLanguage(path),
    canRender: classifyWorkspaceFilePath(path) === "markdown",
    lineCount: file.lineCount,
    summary: t("files.lines", { count: file.lineCount }),
    line: asked === null ? null : Math.min(asked, file.lineCount),
  };
}

export function filesFeature(core: PhoneCore): Feature {
  const places = createPlaces(core);
  const folders = createFolders();
  const files = createOpenFiles();
  const { drafts, newId } = core.composer.services;
  // A machine that is forgotten, by hand or with the account, takes what was read of it along.
  registerEnvironmentDevicePurge((environmentId) => {
    folders.forget(environmentId);
    files.forget(environmentId);
  });
  core.checkoutChanges.subscribe(folders.outdate);
  const translator = () => i18n.translator(i18n.getSnapshot(), mobileFilesMessages);

  /** In place of a screen's content when there is no folder to look into. */
  const noPlace = (t: FilesT, scope: FilesScopeParams) =>
    places.isSettled(scope.environmentId)
      ? { title: t("files.noWorkspace"), detail: t("files.noWorkspaceDetail"), retry: null }
      : places.isAway(scope.environmentId)
        ? { title: t("files.offline"), detail: t("files.offlineDetail"), retry: null }
        : null;
  const offline = (t: FilesT, { refusal }: FilesPlace) => ({
    title: t("files.offline"),
    detail: refusal ?? t("files.offlineDetail"),
    retry: null,
  });

  const browser = (scope: FilesScopeParams) => {
    const rows = browserRows();
    const readState = () => {
      const t = translator();
      const texts = {
        title: t("files.title"),
        search: t("files.search"),
        clearSearch: t("files.clearSearch"),
        recent: t("files.recent"),
        all: t("files.all"),
        collapseAll: t("files.collapseAll"),
        copyPath: t("files.copyPath"),
        copied: t("files.copied"),
        mention: t(scope.threadId === null ? "files.mentionNew" : "files.mention"),
      };
      const base = {
        folder: t("files.title"),
        location: "",
        loading: false,
        message: null,
        notice: null,
        searching: false,
        searchBusy: false,
        canCollapse: false,
        footer: null,
        texts,
      };
      const place = places.read(scope);
      if (place === null) {
        const message = noPlace(t, scope);
        return {
          state: { ...base, loading: message === null, message },
          lists: { rows: [], recent: [] },
        };
      }
      const folder = folders.read(place.key);
      const { search } = folder;
      const away = place.api === null;
      const isSearching = search?.busy === true && !away;
      const state = {
        ...base,
        folder: workspaceFileBasename(place.cwd.replaceAll("\\", "/")) || place.cwd,
        location: displayProjectPath(place.cwd),
        notice: away
          ? (place.refusal ?? t("files.offlineNotice"))
          : folder.failed
            ? t("files.refreshFailed")
            : null,
        searching: search !== null,
        // What a machine that is away was asked is asked again once it is back.
        searchBusy: isSearching,
        canCollapse: search === null && folder.expanded.size > 0,
      };
      if (search !== null) {
        // Rows of an earlier query stay only until the machine can answer this one.
        const found = away && search.answered !== search.query ? [] : (search.rows ?? []);
        const message =
          found.length > 0 || isSearching
            ? null
            : away
              ? offline(t, place)
              : search.failed
                ? {
                    title: t("files.failed"),
                    detail: t("projects.failed"),
                    retry: t("files.retry"),
                  }
                : {
                    title: t("files.noMatches"),
                    detail: t("files.noMatchesDetail", { query: search.query }),
                    retry: null,
                  };
        return {
          state: {
            ...state,
            loading: found.length === 0 && isSearching,
            message,
            notice: message === null ? state.notice : null,
            footer: search.truncated ? t("files.searchTruncated") : null,
          },
          lists: { rows: rows.found({ rows: found, query: search.answered, t }), recent: [] },
        };
      }
      if (folder.result === null) {
        const message = away
          ? offline(t, place)
          : folder.failed
            ? {
                title: t("files.failed"),
                detail: t("projects.failed"),
                retry: t("files.retry"),
              }
            : null;
        return {
          state: { ...state, notice: null, loading: message === null, message },
          lists: { rows: [], recent: [] },
        };
      }
      const isEmpty = folder.tree.length === 0;
      return {
        state: {
          ...state,
          message: isEmpty
            ? { title: t("files.empty"), detail: t("files.emptyDetail"), retry: null }
            : null,
          footer: isEmpty
            ? null
            : folder.result.truncated
              ? t("files.truncated")
              : t("files.count", { count: folder.fileCount }),
        },
        lists: {
          rows: rows.tree({ nodes: folder.tree, expanded: folder.expanded, t }),
          recent: rows.recent({ paths: folder.recent, t }),
        },
      };
    };
    return {
      read: readState,
      subscribe: (onChange: () => void) => {
        let api: unknown = null;
        const first = places.read(scope);
        if (first !== null) {
          api = first.api;
          folders.ensure(first);
        }
        const check = () => {
          const place = places.read(scope);
          // A new connection: the list may have changed while it was away.
          if (place !== null && place.api !== api) {
            api = place.api;
            if (place.api !== null) folders.reconnected(place);
          } else if (place !== null && place.api !== null) {
            folders.ensureRead(place);
          }
          onChange();
        };
        return subscribeAll([places.subscribe, folders.subscribe, i18n.subscribe], check);
      },
    };
  };

  const file = (params: Topics["file"]["params"]["Type"]) => {
    const kind = classifyWorkspaceFilePath(params.path);
    const isImage = kind === "image";
    const isDocument = isDocumentPath(params.path);
    const readsText = !isImage && kind !== "binary";

    const contentOf = (t: FilesT, place: FilesPlace, path: string | null): Content => {
      if (path === null) {
        const message = {
          title: t("files.outside"),
          detail: t("files.outsideDetail"),
          retry: null,
        };
        return { kind: "message", message };
      }
      const held = files.read(place, path);
      if (readsText && held.data !== null) return textContent(t, path, params.line, held);
      if (isImage || (isDocument && place.readsBytes)) {
        // What is on screen stays when the machine goes away; only a new version is read again.
        const version = `${place.key}\n${path}\n${held.version}`;
        return { kind: isImage ? "image" : "document", version };
      }
      if (!readsText) {
        const message = { title: t("files.binary"), detail: t("files.binaryDetail"), retry: null };
        return { kind: "message", message };
      }
      if (place.api === null) return { kind: "message", message: offline(t, place) };
      return textContent(t, path, params.line, held);
    };

    return {
      read: () => {
        const t = translator();
        const place = places.read(params);
        const path = place && pathInside(place, params.path);
        const shown = path ?? params.path;
        const missing = place === null ? noPlace(t, params) : null;
        const content: Content =
          place !== null
            ? contentOf(t, place, path)
            : missing === null
              ? { kind: "loading" }
              : { kind: "message", message: missing };
        const held = place && path !== null ? files.read(place, path) : null;
        return {
          state: {
            name: workspaceFileBasename(shown),
            path: shown,
            folder: folderOf(shown),
            notice:
              place === null || content.kind === "message" || content.kind === "loading"
                ? null
                : place.api === null
                  ? (place.refusal ?? t("files.offlineNotice"))
                  : held?.error != null
                    ? t("files.refreshFailed")
                    : null,
            content,
            texts: {
              copyPath: t("files.copyPath"),
              copied: t("files.copied"),
              copyText: t("files.copyText"),
              textCopied: t("files.textCopied"),
              mention: t(params.threadId === null ? "files.mentionNew" : "files.mention"),
              share: t("files.share"),
              shareFailed: t("files.shareFailed"),
              find: t("files.find"),
              wrap: t("files.wrap"),
              raw: t("files.raw"),
              rendered: t("files.rendered"),
              more: t("files.more"),
              openDocument: t("files.openDocument"),
              documentDetail: t("files.documentDetail"),
              bytesFailed: t("files.fileFailed"),
              imageUnreadable: t("files.imageUnreadable"),
              retry: t("files.retry"),
            },
          },
          lists: { pages: content.kind === "text" ? (held?.pages ?? []) : [] },
        };
      },
      subscribe: (onChange: () => void) => {
        let followed: {
          readonly path: string;
          readonly by: ReturnType<typeof files.follow>;
        } | null = null;
        const check = () => {
          const place = places.read(params);
          const path = place && pathInside(place, params.path);
          if (place === null || path === null) return;
          if (followed?.path !== path) {
            followed?.by.stop();
            followed = {
              path,
              by: files.follow(() => places.read(params), path, readsText),
            };
            folders.opened(place.key, path);
          }
          followed.by.check();
        };
        check();
        const stop = subscribeAll([places.subscribe, files.subscribe, i18n.subscribe], () => {
          check();
          onChange();
        });
        const stopChanges = core.checkoutChanges.subscribe((environmentId, cwd) => {
          const place = places.read(params);
          if (place?.environmentId !== environmentId || (cwd !== null && cwd !== place.cwd)) return;
          followed?.by.outdate();
        });
        return () => {
          stop();
          stopChanges();
          followed?.by.stop();
        };
      },
    };
  };

  const withPlace = (scope: FilesScopeParams, run: (place: FilesPlace) => void) => {
    const place = places.read(scope);
    if (place !== null) run(place);
    return {};
  };

  return implementFeature(filesContract, {
    topics: { browser, file },
    commands: {
      toggleFolder: async (scope) => withPlace(scope, ({ key }) => folders.toggle(key, scope.path)),
      collapseAll: async (scope) => withPlace(scope, ({ key }) => folders.collapseAll(key)),
      search: async (scope) => withPlace(scope, (place) => folders.search(place, scope.query)),
      refresh: async (scope) => {
        const place = places.read(scope);
        const path = place && scope.path !== null ? pathInside(place, scope.path) : null;
        if (place !== null) {
          await (path === null ? folders.refresh(place) : files.load(place, path));
        }
        return {};
      },
      bytes: async (scope, { signal }) => {
        const t = translator();
        const place = places.read(scope);
        const path = place && pathInside(place, scope.path);
        if (place === null || path === null || place.api === null) {
          if (place !== null && path !== null) files.missed(place, path);
          throw bytesFailure("failed", place?.refusal ?? t("files.offlineDetail"));
        }
        const { api, cwd } = place;
        const reference = { cwd, relativePath: path };
        const kind = classifyWorkspaceFilePath(path);
        const isText = kind !== "image" && kind !== "binary";
        const limit = isText
          ? WORKSPACE_FILE_PREVIEW_MAX_BYTES
          : place.readsBytes
            ? MAX_BYTES
            : WORKSPACE_FILE_BINARY_PREVIEW_MAX_BYTES;
        try {
          if (isText) {
            // The machine's reads of bytes are for images and documents only.
            const text = await api.projects.readFile(reference);
            return { base64: bytesToBase64(textBytes(text)), mimeType: "text/plain" };
          }
          if (!place.readsBytes) {
            const { dataBase64, mimeType } = await api.projects.readFileBinary(reference);
            return { base64: dataBase64, mimeType };
          }
          const reading = new AbortController();
          let isTooLarge = false;
          signal.addEventListener("abort", () => reading.abort());
          const read = await readWorkspaceFileBytesFromTransport({
            reference,
            currentTransport: () => {
              const readFileChunk = places.read(scope)?.api?.projects.readFileChunk;
              return readFileChunk && { readFileChunk };
            },
            signal: reading.signal,
            onProgress: ({ totalBytes }) => {
              if (totalBytes <= MAX_BYTES) return;
              isTooLarge = true;
              reading.abort();
            },
          }).catch((error: unknown) => {
            if (!isTooLarge) throw error;
            throw bytesFailure("failed", t("files.tooLargeDetail", { size: sizeOf(MAX_BYTES) }));
          });
          return { base64: bytesToBase64(read.bytes), mimeType: read.mimeType };
        } catch (error) {
          if (error instanceof Error && error.name === "CommandFailure") throw error;
          files.missed(place, path);
          const reason = error instanceof Error ? error.message : "";
          throw bytesFailure("failed", failureMessage(t, reason, limit).message.detail, error);
        }
      },
      mention: async (scope) => {
        const place = places.read(scope);
        const path = (place && pathInside(place, scope.path)) ?? scope.path;
        const mention = `@${serializeComposerMentionPath(path)} `;
        // A new chat's form finds the text as its draft. It is no link's prompt, which would come
        // with a warning, and which a link could then ask to come without.
        const newChatFormId = scope.threadId === null ? newId() : null;
        const chat =
          newChatFormId === null
            ? scopeThreadRef(
                EnvironmentId.make(scope.environmentId),
                ThreadId.make(scope.threadId!),
              )
            : unstartedChatRef(newChatFormId);
        drafts.replaceText(scopedThreadKey(chat), (text) =>
          text === "" || /\s$/u.test(text) ? `${text}${mention}` : `${text} ${mention}`,
        );
        return { newChatFormId };
      },
    },
  });
}
