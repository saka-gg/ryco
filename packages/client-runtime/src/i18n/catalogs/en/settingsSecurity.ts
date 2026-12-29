/** Settings → a device's Security page (network access, pairing, authorized clients) and secret references. */
import { defineMessages } from "../../messages.ts";

export const settingsSecurityMessages = defineMessages("settingsSecurity", {
  "secretReference.hint":
    "Or a reference the node reads when it needs the value: op://vault/item/field (1Password), keychain://service/account or wincred://target (Windows Credential Manager).",
  "secretReference.notConnected": "This node is not connected.",
  "secretReference.checkFailed": "Could not check the reference.",
  "secretReference.unsupported":
    "This node predates secret references and would use this text as the value. Update Ryco on it first.",
  "secretReference.readFrom": "Read from {provider} on this node",
  "secretReference.invalid": "Not a valid {provider} reference. Write it as {example}.",
  "secretReference.checking": "Checking…",
  "secretReference.checkAgain": "Check again",
  "secretReference.check": "Check",
  "secretReference.retry": "Retry",
  "secretReference.resolution.waiting": "Waiting for {provider} on the node to read {variable}.",
  "secretReference.resolution.unknownProvider": "its secret provider",
  "secretReference.resolution.failed": "{variable} did not resolve.",
  "secretReference.resolution.resolved": "{variable} resolves now.",
  "secretReference.provider.onePassword": "1Password",
  "secretReference.provider.keychain": "Keychain",
  "secretReference.provider.windowsCredential": "Windows Credential Manager",
  "secretReference.state.resolved": "Resolves",
  "secretReference.state.locked": "Locked",
  "secretReference.state.denied": "Access denied",
  "secretReference.state.notFound": "Not found",
  "secretReference.state.unavailable": "Unavailable",
  "secretReference.state.timeout": "No answer",
  "secretReference.state.invalid": "Invalid",
  // Settings → a device's Security page. Role names (`viewer`, `operator`, `owner`), policy
  // field names (`requireE2EE`) and `ryco e2ee …` commands are the node's own vocabulary.
  "section.thisConnection": "This connection",
  "section.thisNode": "This node",
  "section.thisSession": "This session",
  "section.identity": "This node's identity",
  "section.clients": "Authorized clients",
  "section.sessions": "Live sessions",
  "section.policy": "Admission policy",
  "section.fallback": "Fallback",
  "panel.subtitle": "What this node will admit, and which client keys it has on file.",
  "panel.refresh": "Refresh",
  "panel.errorTitle": "That didn't work",
  "panel.errorFallback": "That didn't work.",
  "panel.doneTitle": "Done",
  "panel.notJoinedTitle": "This computer is not in a Ryco account yet",
  "panel.notJoinedBody": "Once it is, what protects its connections shows here.",
  "panel.previewFailed": "Unable to preview that change.",
  "panel.qrFailed": "Unable to create the phone QR code.",
  "panel.readFailed": "Unable to read the node's security state.",
  "remote.title": "Open Security on {node}",
  "remote.body":
    "Security administration requires that node's direct local operator channel. Ryco has disabled these controls here so an action can never be applied to this computer by mistake.",
  "connection.local.headline": "Direct to a node on this machine",
  "connection.local.body":
    "This window talks to a Ryco node running here, on this machine. No Ryco Hub sits between them and nothing you send leaves this machine on its way to the node.",
  "connection.hosted.headline": "Through the Ryco Hub",
  "connection.hosted.body":
    "This browser reaches a node through the Ryco Hub relay. What that channel is worth is stated with the channel itself, below.",
  "availability.checking":
    "Checking whether this session can administer the node's security state.",
  "availability.client":
    "This browser is paired as a client. Node security administration is owner-only; open Ryco Desktop on this machine or run `ryco e2ee` on the node. This direct client connection remains available.",
  "availability.unverified":
    "Ryco could not verify that this session may administer the node's security state. Reconnect from Ryco Desktop on this machine or run `ryco e2ee` on the node.",
  "availability.hosted":
    "Your node's client list, live sessions, admission policy, prekey and fallback counters are held on the node and read over its own local interface, which the relay does not carry. Open Ryco on that machine to see them, or run `ryco e2ee` there.",
  "value.unknown": "unknown",
  "value.never": "never",
  "value.none": "none",
  "fact.fingerprint": "Fingerprint",
  "fact.created": "Created",
  "fact.expires": "Expires",
  "fingerprint.title": "Enrollment fingerprint",
  "fingerprint.copy": "Copy",
  "fingerprint.pending":
    "This node's identity fingerprint, from the enrollment now waiting for approval. Compare it character for character wherever you are asked to confirm this machine.",
  "fingerprint.absent":
    "This node's identity fingerprint is shown here only while an enrollment is waiting for approval. At other times, read it from the node with `ryco hub status` on the machine running it.",
  "prekey.title": "Agreement prekey",
  "prekey.description": "The key this node offers for new channels.",
  "prekey.rotate": "Rotate",
  "prekey.rotated": "Prekey rotated.",
  "prekey.noneHeld": "none held",
  "prekey.prekey": "Prekey",
  "prekey.validity": "Validity",
  "prekey.remedyNone":
    "This node holds no agreement prekey for its Hub origin. It re-signs one at startup; rotate to issue one now.",
  "continuity.title": "Continuity",
  "continuity.description": "The lineage paired clients remember this node by.",
  "continuity.breakChain": "Break chain",
  "continuity.mintFresh": "Mint fresh",
  "continuity.broken": "Continuity chain broken.",
  "continuity.minted": "Fresh lineage minted.",
  "continuity.notReadHere": "not read here",
  "continuity.unresolvable": "unresolvable",
  "continuity.advertisable": "advertisable",
  "continuity.reason": "Reason",
  "continuity.lineage": "Lineage",
  "continuity.rotationGeneration": "Rotation generation",
  "continuity.chainLength": "Retained chain length",
  "continuity.startupRepair": "Startup repair",
  "continuity.lastBreak": "Last break",
  "continuity.lastBreakValue": "{reason} at {time}",
  "clients.rowTitle": "Client key …{tail}",
  "clients.rowDescription": "{account} at {origin}",
  "clients.status.pending": "pending",
  "clients.status.approved": "approved",
  "clients.status.revoked": "revoked",
  "clients.hubOrigin": "Hub origin",
  "clients.account": "Account",
  "clients.maxRole": "Maximum role",
  "clients.noneGranted": "none granted",
  "clients.connectsAs": "Connects as",
  "clients.connectedAs": "Connected as (when introduced)",
  "clients.notRecorded": "not recorded",
  "clients.capabilities": "Capabilities",
  "clients.approved": "Approved",
  "clients.revoked": "Revoked",
  "clients.lastSeen": "Last seen",
  "clients.pairingReservation": "Pairing reservation",
  "clients.held": "held",
  "clients.saturated":
    "Pending pairing is saturated, so a new device may not be able to introduce itself. Purge a pending record, or read the fingerprint off the device and open a pairing window naming it.",
  "clients.refusedNotice": {
    one: "{count} pairing attempt was refused because the pending list was full. Clear the count once you have dealt with it, or later readings will be dominated by history.",
    other:
      "{count} pairing attempts were refused because the pending list was full. Clear the count once you have dealt with them, or later readings will be dominated by history.",
  },
  "clients.pairing": "Pairing",
  "clients.emptyTitle": "No client keys on file",
  "clients.emptyDescription": "No device has introduced itself to this node yet.",
  "clients.reduceToViewer": "Reduce to viewer",
  "clients.showQr": "Show phone QR",
  "clients.revoke": "Revoke",
  "clients.delete": "Delete",
  "clients.authorityReduced": "Authority reduced.",
  "clients.clientRevoked": "Client revoked.",
  "clients.recordDeleted": "Record deleted.",
  "clients.approvedScan": "Client approved as {role}. Scan the code on the new device.",
  "clients.approvedNoQr":
    "Client approved as {role}. The QR code was not created; use Show phone QR to retry.",
  "clients.approvedPlain": "Client approved as {role}.",
  "window.title": "Pairing window",
  "window.description":
    "A window lets exactly one device introduce itself, and only the one whose fingerprint you name.",
  "window.fingerprintLabel": "Pairing window fingerprint",
  "window.open": "Open",
  "window.close": "Close",
  "window.opened": "Pairing window opened.",
  "window.closed": "Pairing window closed.",
  "window.stateClosed": "closed",
  "window.stateOpen": "open",
  "window.onlyThisFingerprint": "Only this fingerprint",
  "window.reservation": "Reservation",
  "window.spent": "spent",
  "window.unspent": "unspent",
  "window.readNow": "Read the value below off the device now, before confirming.",
  "refused.title": "Refused attempts",
  "refused.clear": "Clear",
  "refused.cleared": "Refusal count cleared.",
  "refused.unread":
    "How many pairing attempts this node refused because the pending list was full has not been read here.",
  "refused.count": {
    one: "{count} attempt refused because the pending list was full.",
    other: "{count} attempts refused because the pending list was full.",
  },
  "role.viewer": "viewer",
  "role.operator": "operator",
  "role.owner": "owner",
  "safetyNumber.title": "Comparison number",
  "safetyNumber.caption":
    "{digits} digits, in {groups} groups of {perGroup}. The length and the grouping are the only check there is, so read all {digits} in order.",
  "safetyNumber.advisory":
    "Compare this with the number the device itself shows, on the device, before approving it. They match only for this key pair under this Hub account — the same device under a different account reads differently. Approve nothing whose number you have not read off the other screen yourself.",
  "safetyNumber.matchLabel": "This number matches the phone",
  "safetyNumber.matchHint":
    "Read all {digits} digits off the phone's own screen and tick this only if every group is the same; the approve action appears once you have. The characters in this row's title only tell rows apart and are no comparison.",
  "safetyNumber.unavailable":
    "No comparison number is readable for this record, so there is nothing here to check against the device.",
  "sessions.rowTitle": "Session {index}",
  "sessions.emptyTitle": "No sessions",
  "sessions.emptyDescription": "Nothing is connected right now.",
  "sessions.tier": "Tier",
  "sessions.tierNative": "native (IK)",
  "sessions.tierBrowser": "browser (NX)",
  "sessions.suite": "Suite",
  "sessions.established": "Established",
  "sessions.nativeCodeAbsent":
    "Native sessions have no per-session code. Compare this device's long-term number on its record above instead.",
  "sessions.sasAdvisory":
    "Compare this code with the one that browser is showing for this session, on that screen. A match catches accidental wrong-node routing and some network interposition — anyone standing in for this node who is not also serving that browser its page — while the code that browser loaded is honest; it cannot protect against whoever served that page, and a match does not rule out someone sitting in the middle.",
  "sessions.sasUnavailable":
    "No session code reached this listing for that channel, so there is nothing here to compare against the browser holding it.",
  "sessions.webRowDescription":
    "A browser channel this node has open. Its per-session code is below.",
  "policy.requireE2eeTitle": "Require an encrypted channel",
  "policy.requireE2eeDescription": "Refuse plaintext, including for browsers.",
  "policy.requireE2eeLabel": "Require E2EE",
  "policy.strictTitle": "Only approved native client keys",
  "policy.strictDescription":
    "Closes browser and legacy access entirely. Only approved native client keys reach application payload.",
  "policy.strictLabel": "Require approved client E2EE",
  "policy.strictBlocked":
    "This one can only be changed from the node itself. It admits approved native client keys and closes browser and legacy access — including this browser, which is how you are reading this — so turning it on from here would end this session and leave no way back in through it. Run `ryco e2ee policy set --require-approved-client-e2ee` on the machine running the node, where you can still reach it if the result is not what you wanted.",
  "policy.gateRefusal":
    "This build cannot change whether the node admits only approved native client keys. Run `ryco e2ee policy set --require-approved-client-e2ee` on the machine running the node.",
  "policy.valueUnreadable":
    "Its current value on the node has not been read here, so nothing on this row states what it is.",
  "policy.withUnreadable": "{description} {unreadable}",
  "policy.generationTitle": "Policy generation",
  "policy.generationDescription": "Recover a generation that a restore rolled back.",
  "policy.advance": "Advance",
  "policy.generationAdvanced": "Policy generation advanced.",
  "policy.effectiveRequireE2ee": "Effective requireE2EE",
  "policy.admittedPatterns": "Admitted patterns",
  "policy.suiteRegistry": "Suite registry",
  "policy.warnStrict":
    "requireApprovedClientE2EE closes browser and legacy access entirely. Only approved native client keys reach application payload after this, and losing every approved key strands remote access to this node until someone recovers it at the machine — which never relaxes admission policy.",
  "policy.warnWithdrawal":
    "This narrows what the node admits, so it closes live channels. Roughly matching now: {legacy} legacy, {browser} browser, {suite} on a withdrawn suite, and {handshakes} handshake(s) in flight. These move while you read them.",
  "policy.warnNoop": "This changes nothing: the node already admits exactly this.",
  "policy.warnWidenE2ee":
    "Turning this off re-admits plaintext. The node goes back to accepting relay payload it has not encrypted, for browsers and for legacy clients, and the Hub carries that in a form it can read. It closes nothing now — what changes is what the node accepts next.",
  "policy.warnWidenStrict":
    "Clearing this re-admits the browser and legacy tiers. Client keys this node has not approved reach it again on their next connection, under whatever the remaining policy allows.",
  "policy.noWithdrawal":
    "The node reports that this closes no channel it has open now. That is a statement about the live channels and not about what the node will admit afterwards.",
  "policy.summaryCommitted":
    "Policy committed. Closed {legacy} legacy channel(s), {browser} browser channel(s), {suite} suite-withdrawn channel(s); aborted {handshakes} handshake(s) in flight.",
  "policy.summaryUnchanged":
    "Policy unchanged. Closed {legacy} legacy channel(s), {browser} browser channel(s), {suite} suite-withdrawn channel(s); aborted {handshakes} handshake(s) in flight.",
  "policy.recoverWarning":
    "This advances the policy generation past every value this node may already have advertised, and the jump is deliberate. Clients accept only a higher generation than the one they remember, so nothing below the new value can be advertised again. If a restore rolled the record back, recovery does not restore the old values: it commits the fail-closed policy, which admits only approved native client keys and so closes browser and legacy access entirely, including every remote browser session open now. There is no way to tell from here which of the two this will be. Widening it back is a separate, explicit policy change, and if this node's only remaining access was a browser it has to be made at the machine.",
  "preview.title": "Apply this policy change?",
  "preview.leave": "Leave it",
  "preview.apply": "Apply",
  "preview.applied": "Policy applied.",
  "fallback.waiting": "Waiting for the node.",
  "fallback.quietTitle": "Nothing has fallen back",
  "fallback.quiet":
    "Nothing has fallen back in this window. This counts what happened, not what could — a quiet window is not a statement about the next one.",
  "fallback.peerLegacy": "Peer spoke legacy",
  "fallback.peerLegacyMeaning":
    "The other end did not take the encrypted channel, so this one carried readable payload.",
  "fallback.noAdvertisement": "No advertisement",
  "fallback.noAdvertisementMeaning":
    "This node could not offer an encrypted channel, or the offer did not survive the path. It cannot tell which.",
  "fallback.last": "Last {time}",
  "fallback.lastWithOverflows": {
    one: "Last {time} · {count} overflow",
    other: "Last {time} · {count} overflows",
  },
  "fallback.retainedTitle": "Retained occurrences",
  "fallback.windowStarted": "Observation window started {time}.",
  "fallback.overflow":
    "The retained list overflowed, so it is an incomplete account of this window. The shape of what is left is not evidence in either direction.",
  "fallback.undersizedTitle": "Undersized connection",
  "fallback.undersized":
    "This connection asserts a maximum chunk of {asserted} bytes, below the {minimum} bytes an offer needs. Nothing that fits can carry one, so this node offers nothing on this connection.",
  "fallback.reset": "Reset",
  "fallback.resetDone": "Fallback counters reset.",
  "confirm.cancel": "Cancel",
  "action.approve.title": "Approve this client key?",
  "action.approve.body":
    "The device holding this key may then reach this node, at most with the role and capability this approval names. Compare its number against the device first. It takes effect on its next connection, not on anything open now.",
  "action.approve.confirm": "Approve key",
  "action.narrow.title": "Reduce what this client may do?",
  "action.narrow.body":
    "Anything this device has open under the wider authority closes immediately — the node will not confirm the change until those channels are shut. It can reconnect only while the role it connects with fits under the new ceiling. The role it introduced itself with does; if the Hub has raised its account's role since, it is refused, not limited. Its capability grant is left exactly as it is; only the ceiling drops, and changing the capabilities is a separate command on the node.",
  "action.narrow.confirm": "Reduce authority",
  "action.revoke.title": "Revoke this client key?",
  "action.revoke.body":
    "The device loses access now: every channel it has open closes before this is confirmed. It cannot reconnect unless the key is approved again on the node itself (`ryco e2ee client approve`), or its record is deleted and the device introduces itself again — this panel does not re-approve a revoked key. The record stays, so you can see it was revoked.",
  "action.revoke.confirm": "Revoke key",
  "action.purge.title": "Delete this client record?",
  "action.purge.body":
    "The same immediate disconnection as revoking, and the record goes with it — there will be nothing left showing this device was ever here. If it connects again it arrives as a stranger and pairs from scratch.",
  "action.purge.confirm": "Delete record",
  "action.open-window.title": "Open a pairing window for this fingerprint?",
  "action.open-window.body":
    "For a short time this node will accept one introduction, and only from the key whose fingerprint you name. Read that fingerprint off the device itself — a window naming the wrong one lets the wrong device in.",
  "action.open-window.confirm": "Open window",
  "action.close-window.title": "Close the pairing window?",
  "action.close-window.body":
    "No new device can introduce itself until you open another. Anything already introduced keeps its record.",
  "action.close-window.confirm": "Close window",
  "action.clear-refusals.title": "Clear the refused-attempt count?",
  "action.clear-refusals.body":
    "The count goes back to zero. Do this once you have dealt with what caused it, so the next reading is about the next thing rather than about history.",
  "action.clear-refusals.confirm": "Clear count",
  "action.rotate-prekey.title": "Issue a new agreement prekey?",
  "action.rotate-prekey.body":
    "The node makes a fresh key pair and certificate immediately. Clients pick the new one up on their next connection; nothing already open is disturbed.",
  "action.rotate-prekey.confirm": "Rotate prekey",
  "action.recover-policy.title": "Advance the policy generation?",
  "action.recover-policy.confirm": "Advance generation",
  "action.reset-fallback.title": "Reset the fallback counters?",
  "action.reset-fallback.body":
    "Both counts and the retained list go back to empty and a new observation window starts. What was recorded is gone; nothing else changes.",
  "action.reset-fallback.confirm": "Reset counters",
  "action.remint-continuity.title": "Break continuity and mint a fresh lineage?",
  "action.remint-continuity.body":
    "Every device that has paired with this node has to go through the whole pairing ceremony again, in person, before it can reconnect. Do this when you believe the lineage is wrong, not to tidy it up.",
  "action.remint-continuity.confirm": "Mint fresh lineage",
  "action.break-continuity.title": "Break the continuity chain?",
  "action.break-continuity.body":
    "The lineage keeps its name, but every device that pinned this node has to go through the pairing ceremony again before it can reconnect.",
  "action.break-continuity.confirm": "Break chain",
  "record.revokePendingNote":
    "This is a request nothing has approved yet. Revoking it blocks this key here; to turn the request away without blocking the device, delete it instead — it can then introduce itself again.",
  "record.subjectPrompt":
    "It applies to the key below and to no other. Check the fingerprint against the device you meant: two devices paired under one account are told apart by nothing else here.",
  "approval.roleUnknownPending":
    "This request does not say which role the device connects with, so no approval here could let it in. Have the device try again: its next attempt records the role, and the approve action appears on this row.",
  "approval.revokedNotice":
    "A revoked key is not re-approved from here. The role on this record is the one the device introduced itself with, and the Hub may open its channels under another now — a smaller ceiling would refuse the device, a larger one would grant what the Hub no longer assigns. Delete the record and let the device introduce itself again, then approve the new request here, or name the role on the node with `ryco e2ee client approve --max-role`.",
  "approval.numberPrompt":
    "The number below is the one you matched against the phone; read it once more before confirming.",
  "approval.partitionWarning": {
    one: "{count} request is waiting under this account at this Hub. A Hub can open one under this account from a key of its own, and it reads exactly like the phone's except for the fingerprint and the number. Approve only the row whose number matches the phone in your hand, and delete any you cannot account for.",
    other:
      "{count} requests are waiting under this account at this Hub. A Hub can open one under this account from a key of its own, and it reads exactly like the phone's except for the fingerprint and the number. Approve only the row whose number matches the phone in your hand, and delete any you cannot account for.",
  },
  "approval.title": "Approve this client key as {role}?",
  "approval.confirm": "Approve as {role}",
  "approval.ceiling.viewer":
    "This device connects as viewer, so that is the ceiling it is approved at: at most it will be able to read what is there. A smaller ceiling would refuse the device rather than limit it — if this account should not hold that much on this node, revoke the key instead.",
  "approval.ceiling.operator":
    "This device connects as operator, so that is the ceiling it is approved at: at most it will be able to edit files and run terminals. A smaller ceiling would refuse the device rather than limit it — if this account should not hold that much on this node, revoke the key instead.",
  "approval.ceiling.owner":
    "This device connects as owner, so that is the ceiling it is approved at: at most it will be able to also change credentials and server policy. A smaller ceiling would refuse the device rather than limit it — if this account should not hold that much on this node, revoke the key instead.",
  "approval.capability":
    "It is granted the one capability a relay channel carries, {capabilities} — a key approved with none is admitted by nothing and could not connect at all.",
  "qr.title": "Verify this phone",
  "qr.description":
    "On the new phone, open node verification and scan this code. It is bound to that phone's key and expires after five minutes.",
  "qr.imageTitle": "Node approval — scan with Ryco on the new phone",
  "qr.note":
    "The code contains no secret and grants no access by itself. Ryco will reconnect and prove both device keys after the scan.",
  "qr.done": "Done",
});
