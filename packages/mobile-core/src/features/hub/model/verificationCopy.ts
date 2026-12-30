import { englishHubText } from "../texts.ts";
/** What the verification screens say around the trust model's own words. */

export const UNKNOWN_MACHINE = englishHubText("verify.missing");

export const APPROVAL_PATH_TITLE = englishHubText("verify.title");
export const APPROVAL_TITLE = englishHubText("verify.fast");
export const APPROVAL_DETAIL = englishHubText("verify.detail");
export const REQUEST_APPROVAL_LABEL = englishHubText("verify.request");
export const SCAN_APPROVAL_LABEL = englishHubText("verify.scan");
export const CANCEL_REQUEST_LABEL = englishHubText("verify.cancel");
export const USE_RECOVERY_LABEL = englishHubText("verify.recovery");
export const USE_APPROVAL_LABEL = englishHubText("verify.useCode");

// Saved, but the machine did not come back over a new connection.
export const VERIFIED_NOT_CONNECTED = englishHubText("verify.saved");
export const REQUESTED_NOT_CONNECTED = englishHubText("verify.requestSaved");
export const CANCELLED_NOT_CONNECTED = englishHubText("verify.cancelSaved");
