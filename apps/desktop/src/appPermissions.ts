/**
 * Web permissions in the app windows' session (the default session).
 *
 * Electron grants every permission when a session has no handler, which is
 * how the app window ran before dictation. The microphone is narrowed: only
 * the top frame of a Ryco window showing one of the app's own documents may
 * record, and only audio, for dictation. Frames inside it (rendered pages,
 * previews) and any other page in this session are refused, as is the camera.
 * Every other permission keeps Electron's default. The project and computer
 * use browsers run in their own session, which refuses everything
 * (`computerUse/embeddedBrowser.ts`).
 */

export interface AppPermissionQuery {
  readonly permission: string;
  /** What a media request wants (`audio`, `video`); empty when unknown. */
  readonly mediaTypes: ReadonlyArray<string>;
  /** The page asking is a Ryco window's own document. */
  readonly fromAppWindow: boolean;
  readonly isMainFrame: boolean;
  readonly requestingUrl: string;
}

export function isAppPermissionAllowed(
  query: AppPermissionQuery,
  isAppDocumentUrl: (url: string) => boolean,
): boolean {
  if (query.permission !== "media") return true;
  return (
    query.fromAppWindow &&
    query.isMainFrame &&
    query.mediaTypes.length > 0 &&
    query.mediaTypes.every((type) => type === "audio") &&
    isAppDocumentUrl(query.requestingUrl)
  );
}

/** The two session hooks this policy installs; `Electron.Session` has both. */
export interface AppPermissionSession {
  setPermissionRequestHandler(
    handler: (
      webContents: Electron.WebContents,
      permission: string,
      callback: (granted: boolean) => void,
      details: {
        readonly requestingUrl?: string;
        readonly isMainFrame?: boolean;
        readonly mediaTypes?: ReadonlyArray<string>;
      },
    ) => void,
  ): void;
  setPermissionCheckHandler(
    handler: (
      webContents: Electron.WebContents | null,
      permission: string,
      requestingOrigin: string,
      details: {
        readonly requestingUrl?: string;
        readonly isMainFrame?: boolean;
        readonly mediaType?: string;
      },
    ) => boolean,
  ): void;
}

export function installAppPermissionHandlers(
  session: AppPermissionSession,
  input: {
    readonly isAppWindowContents: (contents: Electron.WebContents) => boolean;
    readonly isAppDocumentUrl: (url: string) => boolean;
  },
): void {
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(
      isAppPermissionAllowed(
        {
          permission,
          mediaTypes: details.mediaTypes ?? [],
          fromAppWindow: input.isAppWindowContents(contents),
          isMainFrame: details.isMainFrame === true,
          requestingUrl: details.requestingUrl ?? "",
        },
        input.isAppDocumentUrl,
      ),
    );
  });
  session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    isAppPermissionAllowed(
      {
        permission,
        mediaTypes: details.mediaType ? [details.mediaType] : [],
        fromAppWindow: contents !== null && input.isAppWindowContents(contents),
        isMainFrame: details.isMainFrame === true,
        requestingUrl: details.requestingUrl ?? requestingOrigin,
      },
      input.isAppDocumentUrl,
    ),
  );
}
