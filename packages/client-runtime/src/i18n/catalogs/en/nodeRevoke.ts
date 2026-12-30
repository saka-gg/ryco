/**
 * What revoking a node does and why it failed. `machineAccess/hostedNodeRevoke.ts` says what each
 * sentence has to claim, and its test scans the English for claims it must not make.
 */
import { defineMessages } from "../../messages.ts";

export const nodeRevokeMessages = defineMessages("nodeRevoke", {
  title: "Revoke {node}?",
  subjectPrompt:
    "Check the identifier below against the machine you meant. Two nodes can carry the same name, and this is the only value that tells them apart.",
  revokedNotice:
    "{label} was revoked. It is gone from this Hub's directory for every account, and this cannot be undone.",
  "subject.node": "Node",
  "subject.id": "Node ID",
  "subject.platform": "Platform",
  "subject.unknownPlatform": "Unknown platform",
  "consequence.access":
    "Every Hub grant on this node stops working immediately, for everyone authorized through this Hub — not only for you — and any relay channel it has open right now closes.",
  "consequence.direct":
    "Clients paired directly with that machine are separate and keep working. Those are managed on the machine itself, with the ryco auth command.",
  "consequence.directory":
    "It leaves the directory for every account on this Hub, not only yours, and stays gone. There is no undo here and no state it can return to.",
  "consequence.return":
    "Putting that machine back starts on the machine itself: use “Leave this Hub” there, then enroll it again with a new device code and your approval. It is a new enrollment, not a reconnection.",
  "consequence.reach":
    "All of that is recorded here, on the Hub. A node that is offline, unreachable, or long gone is revoked in exactly the same way — which is the point of doing it from here.",
  confirm: "Revoke this node",
  pending: "Revoking…",
  cancel: "Cancel",
  dismiss: "Back to the list",
  "failure.invalidResponse":
    "The Hub accepted the request and its answer could not be read, so whether this node was revoked is not known here. Refresh the list and check before trying again.",
  "failure.transport":
    "The request left this browser and no answer came back, so whether this node was revoked is not known here. Check your connection, then refresh the list and look before trying again.",
  "failure.transport.app":
    "The request left this device and no answer came back, so whether this node was revoked is not known here. Check your connection, then refresh the list and look before trying again.",
  "failure.csrf":
    "This request could not be verified, so nothing was changed. Refresh the page and try again.",
  "failure.csrf.app":
    "This request could not be verified, so nothing was changed. Close this screen and try again.",
  "failure.unauthorized":
    "Your Hub session is no longer valid, so nothing was changed. Sign in and try again.",
  "failure.forbidden": "Only an owner of this Hub can revoke a node. Nothing was changed.",
  "failure.notFound":
    "The Hub has no active node under this identifier: it was already revoked, or it is not this Hub's. Either way there is nothing here left to revoke.",
  "failure.conflict":
    "The Hub reported a conflicting change on this node, so nothing was changed. Refresh and look at it again before retrying.",
  "failure.rateLimited":
    "The Hub is refusing further owner changes for now, so nothing was changed. Wait a little and try again.",
  "failure.badRequest": "The Hub refused this request, so nothing was changed.",
  "failure.fallback": "This node could not be revoked. Nothing was changed. Try again in a moment.",
});
