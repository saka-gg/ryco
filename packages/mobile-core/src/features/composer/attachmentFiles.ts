/**
 * The files a person picked, held by the host. The core names a file by the reference the app
 * gave it (a path relative to the app's own container, so it survives an update) and never sees
 * its bytes on the bridge, except an image, which a turn carries inline.
 */
export interface AttachmentFilesService {
  /** A picked image as a data URL, read once its message goes out. */
  readonly readDataUrl: (reference: string) => Promise<string>;
  /** Keeps bytes read from a machine as if they had been picked. Resolves to the reference. */
  readonly save: (name: string, bytes: Uint8Array) => Promise<string>;
  /** Streams the file as the body of one POST; rejects when the server was not reached. */
  readonly upload: (input: {
    readonly reference: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly signal?: AbortSignal;
    /** 0 to 1. */
    readonly onProgress?: (progress: number) => void;
  }) => Promise<{ readonly status: number; readonly body: string }>;
  /**
   * Deletes the picked files of earlier launches but these. Called once per launch; a file picked
   * since the app started is left alone, whether named here or not.
   */
  readonly keepOnly: (references: ReadonlyArray<string>) => Promise<void>;
}
