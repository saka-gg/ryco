/** Settings → Account: the Hub identity, sign-in, recovery, profile and encrypted devices. */
import { defineMessages } from "../../messages.ts";

export const settingsAccountMessages = defineMessages("settingsAccount", {
  "failure.configuration_invalid.headline": "Hub configuration is invalid",
  "failure.configuration_invalid.detail":
    "The address this backend started with was rejected. Check it and restart.",
  "failure.identity_unavailable.headline": "Can't read this machine's Hub key",
  "failure.identity_unavailable.detail":
    "The system keychain is locked or unavailable. Unlock it, then try again.",
  "failure.identity_store_unavailable.headline":
    "Can't open a key store for this machine's Hub key",
  "failure.identity_store_unavailable.detail":
    "No system credential store answered when Ryco started. Unlock or start it (on Linux, a Secret Service such as GNOME Keyring), or allow the permissioned-file fallback in advanced options, then restart Ryco.",
  "failure.identity_origin_mismatch.headline": "Enrolled with a different Hub",
  "failure.identity_origin_mismatch.detail":
    "This machine's key belongs to another Hub. Leave that Hub to enrol here.",
  "failure.enrollment_unavailable.headline": "Enrollment was denied",
  "failure.enrollment_unavailable.detail":
    "Someone declined this request on the Hub. Check with them before trying again.",
  "failure.enrollment_expired.headline": "Enrollment expired",
  "failure.enrollment_expired.detail": "The request timed out before it was approved.",
  "failure.authentication_failed.headline": "The Hub rejected this machine's key",
  "failure.authentication_failed.detail":
    "Check this node's status on the Hub. If it was removed there, leave and enrol again.",
  "failure.connection_replaced.headline": "Another process connected as this machine",
  "failure.connection_replaced.detail":
    "Two copies of Ryco can't share one Hub identity. Stop the other one, then retry.",
  "failure.protocol_invalid.headline": "The Hub connection kept failing",
  "failure.protocol_invalid.detail":
    "Ryco stopped retrying after repeated protocol errors. Update Ryco and the Hub.",
  "failure.network_unavailable.headline": "Can't reach the Hub",
  "failure.tls_unavailable.headline": "Can't reach the Hub securely",
  "failure.authentication_timeout.headline": "The Hub didn't respond",
  "failure.server_draining.headline": "The Hub is restarting",
  "failure.rate_limited.headline": "The Hub is rate limiting",
  "failure.heartbeat_timeout.headline": "The Hub stopped responding",
  "failure.slow_consumer.headline": "The connection fell behind",
  "failure.internal_error.headline": "The Hub connection failed",
  "selfHealing.identity_unavailable": "Unlock the system keychain to reconnect sooner.",
  "selfHealing.connection_replaced":
    "Another copy of Ryco is using this machine's Hub identity. Stop it to connect here.",
  "selfHealing.authentication_failed":
    "If this machine was removed on the Hub, leave and enrol again.",

  "status.notConnected": "Not connected",
  "status.off": "Turned off",
  "status.offDetail": "This machine stays enrolled.",
  "status.readyToEnrol": "Ready to enrol",
  "status.readyToEnrolDetail": "Start enrollment, then approve this machine on your Hub.",
  "status.awaitingApproval": "Waiting for approval on the Hub",
  "status.awaitingApprovalDetail": "Compare every field below before approving.",
  "status.connecting": "Connecting",
  "status.authenticating": "Authenticating",
  "status.connected": "Connected",
  "status.activeSessions": { one: "{count} active session", other: "{count} active sessions" },
  "status.retrying": "Retrying automatically.",
  "status.retryingNow": "Retrying now.",
  "status.retryingIn": "Retrying automatically in {time}.",
  "status.reconnecting": "Reconnecting",
  "status.nextAttemptNow": "Retrying now",
  "status.nextAttemptIn": "Next attempt in {time}",
  "status.attempt": "attempt {attempt}",
  "status.countdownSeconds": "{seconds}s",
  "status.countdownMinutes": "{minutes}m",
  "status.revoked": "Revoked at the Hub",
  "status.revokedDetail":
    "This will not retry. Leaving erases this machine's key so you can enrol again.",
  "status.incompatible": "Incompatible Hub version",
  "status.incompatibleDetail":
    "This will not retry. Update Ryco, or the Hub, so both speak the same protocol.",
  "status.stopping": "Shutting down",

  "trust.verified": "Encrypted · Verified locally",
  "trust.accountTrusted": "Encrypted · Account trusted",
  "trust.thisDevice": "This device",
  "trust.connected": "Connected",
  "trust.online": "Online",
  "trust.offline": "Offline",
  "trust.directReady": "Direct access ready",
  "trust.identityConflict": "Identity changed · Locked",
  "trust.securing": "Securing this device…",
  "trust.revoked": "This device was revoked on the Hub · Sign in again",
  "trust.needsVerification": "Needs verification",

  "advanced.show": "Show advanced options",
  "advanced.hide": "Hide advanced options",
  "advanced.summary": "Key custody, startup ownership, CLI flags, and bounded relay diagnostics.",
  "advanced.fallback.title": "Protected key fallback",
  "advanced.fallback.status":
    "Changing this launch setting restarts Ryco. It never moves or exports an existing key.",
  "advanced.fallback.label": "Allow permissioned-file Hub key storage",
  "advanced.fallback.loading": "Loading local launch configuration and identity state.",
  "advanced.fallback.windows":
    "Unavailable on Windows. Ryco requires the system credential store on this host.",
  "advanced.fallback.locked":
    "Locked while this machine holds Hub identity material. Leave the Hub before changing it.",
  "advanced.fallback.unreadableOn":
    "Identity custody is unreadable, so an enabled fallback cannot be turned off.",
  "advanced.fallback.unreadableOff":
    "Enable this only as a recovery action when an existing file-backed identity cannot be read.",
  "advanced.fallback.default":
    "Ryco still prefers the system credential store. This only permits the hardened POSIX file fallback when that store is unavailable.",
  "advanced.startup.title": "Who owns startup",
  "advanced.startup.description":
    "The desktop app owns Hub launch values for its bundled server and restarts that server to apply them. Exported Hub environment variables do not override this panel.",
  "advanced.startup.status":
    "The Hub address stays outside ordinary server settings, diagnostics, and support output.",
  "advanced.cli.title": "CLI equivalents",
  "advanced.cli.description":
    "Use these flags for a headless Ryco node. Explicit flags override matching environment variables.",
  "advanced.cli.status":
    "Use RYCO_HUB_NODE_NAME instead of --hub-node-name when environment configuration is preferable. Boolean flags also support canonical --no-... forms.",
  "advanced.diagnostics.title": "Relay diagnostics",
  "advanced.diagnostics.description":
    "Bounded local counters only. No Hub address, key, ticket, project, path, or payload is exposed here.",
  "advanced.diagnostics.openGuide": "Open relay guide",
  "advanced.diagnostics.protocol": "Protocol",
  "advanced.diagnostics.channels": "Channels",
  "advanced.diagnostics.queue": "Relay queue",
  "advanced.diagnostics.reconnect": "Reconnect",
  "advanced.diagnostics.loading": "Loading",
  "advanced.diagnostics.notNegotiated": "Not negotiated",
  "advanced.diagnostics.attemptIn": "Attempt {attempt}, {seconds}s",
  "advanced.diagnostics.attempt": "Attempt {attempt}",
  "advanced.diagnostics.notScheduled": "Not scheduled",

  "action.enable": "Enable",
  "action.disable": "Turn off",
  "action.enroll": "Start enrollment",
  "action.cancel-enrollment": "Cancel",
  "action.open-hub": "Open Hub",
  "action.retry": "Retry now",
  "action.leave": "Leave this Hub",
  "action.restart": "Restart Ryco",
  "action.working": "Working…",
  "dialog.cancel": "Cancel",

  "error.readStatus": "Unable to read Hub status.",
  "error.readConfig": "Unable to read Hub launch configuration.",
  "error.readIdentity": "Unable to read the native account setup state.",
  "error.secureSetup": "Automatic secure setup did not finish. Retry when the Hub is reachable.",
  "error.clearSession": "Unable to clear the native account session.",
  "error.refreshMachines": "Unable to refresh this account's machine directory.",
  "error.approvalMismatch":
    "That approval code does not match this Desktop client, machine, account, or current node security state.",
  "error.introduce":
    "Unable to introduce this Desktop client to that machine. Confirm it is online and retry.",
  "error.githubLastMethod": "Add another primary sign-in method before disconnecting GitHub.",
  "error.githubUnavailable": "GitHub account access is temporarily unavailable.",
  "error.enableFailed":
    "Ryco couldn't save the Hub connection setting, so enrollment didn't start.",
  "error.restartUnavailable": "Desktop restart is unavailable.",
  "error.generic": "That didn't work.",
  "error.saveOrigin": "Unable to save the Hub address.",
  "error.nodeNameLength": "Use 100 characters or fewer.",
  "error.saveNodeName": "Unable to save the Hub node name.",
  "error.saveKeyStorage": "Unable to save the key storage setting.",
  "error.guideNotOpened": "The relay guide could not be opened.",
  "error.openGuide": "Unable to open the relay guide.",
  "confirm.allowFileStore":
    "Allow permissioned-file storage when the system credential store is unavailable? Ryco will restart. Existing keys are not moved.",
  "confirm.stopFileStore": "Stop allowing permissioned-file Hub key storage? Ryco will restart.",
  "origin.empty": "Enter a Hub address.",
  "origin.too_long": "That address is too long.",
  "origin.not_a_url": "That doesn't look like an address.",
  "origin.insecure_scheme": "A Hub address must use https.",
  "origin.has_credentials": "Remove the username and password from the address.",
  "origin.has_path": "Use the Hub's address only, without a path.",
  "origin.invalid": "That address can't be used.",

  "hub.title": "Hub",
  "hub.connection": "Connection",
  "hub.connectAccountBelow":
    "Connect your Ryco account below. Ryco will register this computer with this Hub automatically.",
  "hub.loading": "Loading…",
  "hub.connectionDescription":
    "Reach this computer from anywhere, including behind NAT or CGNAT, without opening a port.",
  "hub.stale": "{status} · last checked {seconds}s ago",
  "hub.readyForAccount": "Ready for account setup",
  "hub.restartRequired": "Saved Hub settings apply after Ryco restarts.",
  "enrollment.compare": "Compare every field with the Hub's approval screen before approving.",
  "enrollment.label": "Label",
  "enrollment.platform": "Platform",
  "enrollment.version": "Version",
  "enrollment.algorithm": "Algorithm",
  "enrollment.fingerprint": "Fingerprint",
  "enrollment.expires": "Expires",
  "enrollment.deviceCode": "Device code",
  "enrollment.copy": "Copy",
  "enrollment.approveAt":
    "Approve it at {origin}: open your machines, choose Enroll node, and enter the device code.",
  "enrollment.approveOnHub":
    "Approve it on your Hub: open your machines, choose Enroll node, and enter the device code.",
  "enrollment.codeRoutesOnly":
    "The device code only routes the request. It does not prove which machine you are approving.",
  "enrollment.fingerprintDiffers":
    "If the fingerprint on the Hub differs by even one character, deny it there and cancel here.",
  "account.title": "Ryco account",
  "account.checking": "Checking this Mac's native account setup…",
  "account.finishDescription":
    "You are signed in. Finish setup to register this Mac with the Hub and verify local trust automatically.",
  "account.readyDescription":
    "You are signed in. Ryco chooses this device's secure connection automatically; this Mac's node status is shown above.",
  "account.signedOutDescription":
    "Sign in in your browser. Ryco will claim this Mac's node and verify its local trust automatically.",
  "account.failedDescription":
    "Automatic secure setup did not finish. Existing node and trust state are preserved while you retry.",
  "account.status.nodeSetupNeeded": "Signed in · Node setup needed",
  "account.status.complete": "Secure setup complete",
  "account.status.attention": "Setup needs attention",
  "account.status.signedOut": "Not signed in",
  "account.finishing": "Finishing setup…",
  "account.finish": "Finish setup",
  "account.manage": "Manage account",
  "account.signOut": "Sign out",
  "account.openingBrowser": "Opening browser…",
  "account.retrySetup": "Retry secure setup",
  "account.connect": "Connect account",
  "machines.title": "Workspace machines",
  "machines.description":
    "Connect, open, and manage each machine independently. Cached lists remain read-only until connected.",
  "machines.summary": "{online} online · {connected} connected",
  "machines.refresh": "Refresh",
  "machines.verify": "Verify",
  "machines.verifyIndependently": "Verify independently",
  "machines.addDirect": "Add direct access",
  "machines.addingDirect": "Adding direct access…",
  "machines.removeDirect": "Remove direct access",
  "machines.open": "Open",
  "machines.disconnect": "Disconnect",
  "machines.connect": "Connect",
  "machines.codePlaceholder": "Paste the approval code shown by this exact node",
  "machines.codeLabel": "Machine approval code",
  "github.linkedDescription":
    "Use this GitHub identity to sign in to Ryco. Repository access remains separate.",
  "github.description":
    "Connect GitHub as another way to sign in. Ryco requests no repository access.",
  "github.disconnect": "Disconnect",
  "github.connect": "Connect GitHub",
  "github.disconnectTitle": "Disconnect GitHub?",
  "github.disconnectDescription":
    "GitHub stops working as a Ryco sign-in method. Ryco refuses this change when it is your only primary sign-in method. Repository access is separate.",
  "github.disconnectConfirm": "Disconnect GitHub",
  "address.title": "Hub address",
  "address.description": "The address of the Hub you or your team operate.",
  "address.locked": "Locked while this machine is enrolled. Leave this Hub to change it.",
  "address.useSuggestion": "Use {origin}",
  "address.saveAndRestart": "Save and restart",
  "name.title": "Device name",
  "name.description":
    "Choose the name proposed on the Hub approval screen. Leave it blank for a stable automatic name.",
  "name.lockedPending":
    "Locked while enrollment is pending. Cancel enrollment to change the proposed name.",
  "name.lockedEnrolled":
    "After enrollment, rename the device in Device settings or its Hub details. The name is shared across your apps.",
  "name.placeholder": "Automatic: machine name · node code",
  "name.label": "Hub node name",
  "name.saving": "Saving…",
  "access.title": "Who can connect",
  "access.description":
    "Managed on the Hub, not here. Sessions arriving through the Hub carry a role: viewer reads, operator edits files and runs terminals, owner also changes credentials and server policy.",
  "leave.title": "Leave this Hub?",
  "leave.description":
    "This erases this machine's Hub key. You can enrol again afterwards, but it will join as a new machine and needs a new approval.",
  "leave.notRevoked":
    "It does {not} revoke anything on the Hub. The old entry stays there until an owner removes it.",
  "leave.not": "not",
  "leave.keep": "Keep it",
  "leave.confirm": "Erase this machine's key",
  "stepUp.title": "Confirm this account change",
  "stepUp.description":
    "Enter a current code from your authenticator app. The pending GitHub authorization is reused; Ryco does not reopen the browser.",
  "stepUp.codeLabel": "Authenticator code",
  "stepUp.confirm": "Confirm",
});
