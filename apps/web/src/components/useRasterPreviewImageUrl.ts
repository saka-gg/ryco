import type { EnvironmentId } from "@ryco/contracts";
import { useEffect, useRef, useState } from "react";

import { ensureEnvironmentApi } from "../environmentApi";
import { readEnvironmentServerConfig } from "../hooks/useChatsAvailability";
import { errorMessage } from "../lib/errorMessage";
import { readEnvironmentWorkspaceFileBytes } from "./previewWorkspaceFileBytes";
import {
  decodeBase64Bytes,
  isInertRasterImageMimeType,
  selectServerReadsFileChunks,
  type PreviewImageSource,
} from "./PreviewPanel.logic";

export type PreviewImageState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly url: string }
  | { readonly status: "error"; readonly message: string };

const LOADING: PreviewImageState = { status: "loading" };

export interface RasterPreviewInput {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly relativePath: string;
  readonly source: PreviewImageSource;
  /** Changes when the agent touched the file, so the image is read again. */
  readonly refreshKey: string | null;
}

/**
 * A raster image's bytes and sniffed type. Nodes that serve chunked reads send
 * them in bounded pieces, so an image larger than one relay message (about
 * 3 MiB) still arrives on hosted; older nodes, and a node whose config is not
 * known yet, take the single binary read. The path is decided once per read:
 * a config arriving later never reads the image again.
 */
async function readRasterImageBytes(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly signal: AbortSignal;
}): Promise<{ readonly bytes: Uint8Array<ArrayBuffer>; readonly mimeType: string }> {
  const { environmentId, cwd, relativePath, signal } = input;
  if (selectServerReadsFileChunks(readEnvironmentServerConfig(environmentId)) === true) {
    return readEnvironmentWorkspaceFileBytes({ environmentId, cwd, relativePath, signal });
  }
  const result = await ensureEnvironmentApi(environmentId).projects.readFileBinary({
    cwd,
    relativePath,
  });
  return { bytes: decodeBase64Bytes(result.dataBase64), mimeType: result.mimeType };
}

/**
 * Raster bytes render through an object URL, which avoids building (and
 * keeping) a multi-megabyte data: URL string. Each URL is revoked once it is
 * replaced or the preview unmounts.
 */
export function useRasterPreviewImageUrl(input: RasterPreviewInput): PreviewImageState {
  const { environmentId, cwd, relativePath, source, refreshKey } = input;
  const requestKey = JSON.stringify([environmentId, cwd, relativePath]);
  const [state, setState] = useState<{ key: string; image: PreviewImageState } | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (source !== "raster" || !environmentId || !cwd) {
      return;
    }
    let active = true;
    const controller = new AbortController();
    void Promise.resolve()
      .then(() =>
        readRasterImageBytes({ environmentId, cwd, relativePath, signal: controller.signal }),
      )
      .then((result) => {
        if (!active) return;
        if (!isInertRasterImageMimeType(result.mimeType)) {
          throw new Error("Not a supported image.");
        }
        const url = URL.createObjectURL(new Blob([result.bytes], { type: result.mimeType }));
        const previous = objectUrlRef.current;
        objectUrlRef.current = url;
        setState({ key: requestKey, image: { status: "ready", url } });
        // An already decoded <img> keeps rendering after its URL is revoked.
        if (previous) URL.revokeObjectURL(previous);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setState({
          key: requestKey,
          image: { status: "error", message: errorMessage(error, "Couldn’t load this image.") },
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new refresh key re-reads the image
  }, [cwd, environmentId, refreshKey, relativePath, requestKey, source]);

  useEffect(
    () => () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    },
    [],
  );

  return state?.key === requestKey ? state.image : LOADING;
}
