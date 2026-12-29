/**
 * What a remote screen is made of, on its way to the native view that draws it. Pictures do not
 * cross the JSON bridge: the host takes the bytes by the stream's id, which the view made up and
 * named in its topic, so its renderer exists before the first of them.
 *
 * Nobody keeps a picture here: not in memory after the call, not on disk, not in a log.
 */
export type RemoteFrameKind =
  /** H.264 parameter sets (Annex B): the decoder starts over with them. */
  | "video-config"
  /** An H.264 access unit (Annex B) that needs no other. */
  | "video-key"
  /** An H.264 access unit that builds on the ones before it. */
  | "video-delta"
  /** One whole JPEG or PNG, as bytes or as Base64. */
  | "image"
  /** The picture shown is of something else now: draw nothing until the next one. */
  | "clear";

export interface RemoteFrameSink {
  readonly show: (
    streamId: string,
    kind: RemoteFrameKind,
    data: Uint8Array | string | null,
  ) => void;
}
