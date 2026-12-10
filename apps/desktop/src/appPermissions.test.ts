import { describe, expect, it } from "vite-plus/test";

import {
  type AppPermissionQuery,
  type AppPermissionSession,
  installAppPermissionHandlers,
  isAppPermissionAllowed,
} from "./appPermissions.ts";

const APP_URL = "http://127.0.0.1:3773/";
const isAppDocumentUrl = (url: string) => url.startsWith(APP_URL);

const dictation: AppPermissionQuery = {
  permission: "media",
  mediaTypes: ["audio"],
  fromAppWindow: true,
  isMainFrame: true,
  requestingUrl: `${APP_URL}chat`,
};

describe("isAppPermissionAllowed", () => {
  it("lets the app's own top frame record audio", () => {
    expect(isAppPermissionAllowed(dictation, isAppDocumentUrl)).toBe(true);
  });

  it.each<[string, Partial<AppPermissionQuery>]>([
    ["the camera", { mediaTypes: ["video"] }],
    ["audio with the camera", { mediaTypes: ["audio", "video"] }],
    ["an unknown media type", { mediaTypes: [] }],
    ["a frame inside the app", { isMainFrame: false }],
    ["a page that is not an app window", { fromAppWindow: false }],
    ["a foreign document", { requestingUrl: "https://example.com/" }],
  ])("refuses the microphone to %s", (_name, change) => {
    expect(isAppPermissionAllowed({ ...dictation, ...change }, isAppDocumentUrl)).toBe(false);
  });

  it("keeps Electron's default for every other permission", () => {
    expect(
      isAppPermissionAllowed(
        { ...dictation, permission: "notifications", fromAppWindow: false, mediaTypes: [] },
        isAppDocumentUrl,
      ),
    ).toBe(true);
  });
});

describe("installAppPermissionHandlers", () => {
  it("answers requests and checks with the policy", () => {
    const handlers: {
      request?: Parameters<AppPermissionSession["setPermissionRequestHandler"]>[0];
      check?: Parameters<AppPermissionSession["setPermissionCheckHandler"]>[0];
    } = {};
    const appContents = {} as Electron.WebContents;
    const otherContents = {} as Electron.WebContents;
    installAppPermissionHandlers(
      {
        setPermissionRequestHandler: (handler) => {
          handlers.request = handler;
        },
        setPermissionCheckHandler: (handler) => {
          handlers.check = handler;
        },
      },
      { isAppWindowContents: (contents) => contents === appContents, isAppDocumentUrl },
    );
    const request = handlers.request!;
    const check = handlers.check!;
    const answers: boolean[] = [];
    const details = { requestingUrl: APP_URL, isMainFrame: true, mediaTypes: ["audio"] };
    request(appContents, "media", (granted) => answers.push(granted), details);
    request(otherContents, "media", (granted) => answers.push(granted), details);
    request(appContents, "media", (granted) => answers.push(granted), {
      ...details,
      mediaTypes: ["video"],
    });
    expect(answers).toEqual([true, false, false]);

    expect(check(appContents, "media", APP_URL, { isMainFrame: true, mediaType: "audio" })).toBe(
      true,
    );
    expect(check(null, "media", APP_URL, { isMainFrame: true, mediaType: "audio" })).toBe(false);
    expect(check(appContents, "media", APP_URL, { isMainFrame: false, mediaType: "audio" })).toBe(
      false,
    );
    expect(check(null, "clipboard-sanitized-write", APP_URL, { isMainFrame: true })).toBe(true);
  });
});
