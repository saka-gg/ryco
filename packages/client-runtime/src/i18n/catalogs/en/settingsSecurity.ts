/** Settings → a device's Security page (network access, pairing, authorized clients) and secret references. */
import { defineMessages } from "../../messages.ts";

export const settingsSecurityMessages = defineMessages("settingsSecurity", {
  "secretReference.hint":
    "Or a reference the node reads when it needs the value: op://vault/item/field (1Password) or keychain://service/account.",
  "secretReference.notConnected": "This node is not connected.",
  "secretReference.checkFailed": "Could not check the reference.",
  "secretReference.unsupported":
    "This node predates secret references and would use this text as the value. Update Ryco on it first.",
  "secretReference.readFrom": "Read from {provider} on this node",
  "secretReference.invalid": "Not a valid {provider} reference. Write it as {example}.",
  "secretReference.checking": "Checking…",
  "secretReference.checkAgain": "Check again",
  "secretReference.check": "Check",
  "secretReference.provider.onePassword": "1Password",
  "secretReference.provider.keychain": "Keychain",
  "secretReference.state.resolved": "Resolves",
  "secretReference.state.locked": "Locked",
  "secretReference.state.denied": "Access denied",
  "secretReference.state.notFound": "Not found",
  "secretReference.state.unavailable": "Unavailable",
  "secretReference.state.timeout": "No answer",
  "secretReference.state.invalid": "Invalid",
});
