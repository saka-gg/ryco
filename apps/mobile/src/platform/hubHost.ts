import { installHubHost, type PasskeyPort } from "@ryco/mobile-core/platform/hubHost";

import { mobileAppLifecycle } from "./appLifecycle";
import { beginNativeBackgroundStay, rycoAppRuntimeNative } from "./appRuntimeNative";
import { mobileAuthorizationBrowser } from "./authorizationBrowser";
import {
  readMobileAppVariant,
  readMobileAppVersion,
  readMobileDeviceLabel,
  readMobileHostedConfig,
  readMobileNativePlatform,
} from "./config";
import { mobileDeviceSecrets } from "./deviceSecrets";
import { mobileHardwareDeviceKey } from "./hardwareDeviceKey";
import { mobileKV } from "./kv";
import { mobileSecretKV } from "./secretKv";

/**
 * Loaded at the first ceremony: requiring it reaches into `NativeModules`, which the direct plane
 * never needs. The casts widen the library's extension typings to what WebAuthn allows; the
 * server's extensions pass through verbatim.
 */
const passkeyModule = async () => (await import("react-native-passkey")).Passkey;

const mobilePasskeys: PasskeyPort = {
  isSupported: async () => (await passkeyModule()).isSupported(),
  get: async (request) => {
    const passkey = await passkeyModule();
    return await passkey.get(request as Parameters<typeof passkey.get>[0]);
  },
  create: async (request) => {
    const passkey = await passkeyModule();
    return await passkey.create(request as Parameters<typeof passkey.create>[0]);
  },
};

// The Hub plane over Expo's modules. `hostedHub/state` imports this for its effect, which
// `index.ts` runs before any screen. Each member is asked at first use, so Metro's inline requires
// load no native module here.
installHubHost({
  kv: () => mobileKV,
  secretKV: () => mobileSecretKV,
  deviceSecrets: () => mobileDeviceSecrets,
  deviceKey: () => mobileHardwareDeviceKey,
  appLifecycle: () => mobileAppLifecycle,
  build: () => ({
    platform: readMobileNativePlatform(),
    variant: readMobileAppVariant(),
    appVersion: readMobileAppVersion(),
    deviceLabel: readMobileDeviceLabel(),
    hosted: readMobileHostedConfig(),
  }),
  browser: () => mobileAuthorizationBrowser,
  passkeys: () => mobilePasskeys,
  beginBackgroundStay: () => {
    const native = rycoAppRuntimeNative();
    return native === null ? null : (expire) => beginNativeBackgroundStay(native, expire);
  },
  inflateRaw: () => {
    const native = rycoAppRuntimeNative();
    return native === null
      ? null
      : (body, maxOutputBytes) => native.inflateRaw(body, maxOutputBytes);
  },
});
