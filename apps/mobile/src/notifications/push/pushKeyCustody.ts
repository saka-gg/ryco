import { requireOptionalNativeModule } from "expo";

import {
  checkPushKeyAtLaunch,
  createPushKeyCustody,
} from "@ryco/mobile-core/features/notifications/model/pushKeyCustody";
import type { RycoPushNativeModule } from "@ryco/mobile-core/features/notifications/model/pushKeyStore";
import { mobileKV } from "../../platform/kv";

let mobileModule: RycoPushNativeModule | null | undefined;
let mobileCustody: (() => Promise<void>) | undefined;

/** This build's `RycoPush` module when it can hold a push key; null on Android or without the extension. */
export function readMobileRycoPush(): RycoPushNativeModule | null {
  if (mobileModule === undefined) {
    const native = requireOptionalNativeModule<RycoPushNativeModule>("RycoPush");
    mobileModule = native !== null && native.isAvailable() ? native : null;
  }
  return mobileModule;
}

/**
 * The app's one custody check, shared by the launch and the push key store so
 * a key the store just created is never taken for an earlier installation's.
 */
export function ensureMobilePushKeyCustody(): Promise<void> {
  const native = readMobileRycoPush();
  if (native === null) return Promise.resolve();
  mobileCustody ??= createPushKeyCustody(native, mobileKV);
  return mobileCustody();
}

/** {@link checkPushKeyAtLaunch} with this build's key and the app's storage. */
export function checkMobilePushKeyAtLaunch(): Promise<{ readonly retireEarlierKey: boolean }> {
  return checkPushKeyAtLaunch({ custody: ensureMobilePushKeyCustody, kv: mobileKV });
}
