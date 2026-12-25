import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import {
  Confirmation,
  IconChoice,
  MachineActionId,
  MachineKind,
  MachinePage,
  MachineRow,
} from "../connection/contract.ts";
import { HOSTED_TONES } from "./model/hostedAuthModel.ts";
import { HUB_MACHINE_BLOCKERS } from "./model/hubMachinesModel.ts";

/** Both ids of a Hub machine: one enrolled anew keeps neither page nor verification. */
const NodeReference = { nodeId: Schema.String, environmentId: Schema.String };
const Node = Schema.Struct(NodeReference);

const Status = Schema.Struct({
  label: Schema.String,
  /** The color the word is drawn in. It never claims more than the word does. */
  tone: Schema.Literals(HOSTED_TONES).annotate({ identifier: "Tone" }),
  /** The whole status, for VoiceOver. */
  text: Schema.String,
}).annotate({ identifier: "Status" });

const Notice = Schema.Struct({ title: Schema.String, message: Schema.String }).annotate({
  identifier: "Notice",
});

const FAILURE_REASONS = [
  "missing-signer",
  "missing-token",
  "proof-signing-failed",
  "token-invalidated",
  "request-timeout",
  "transport-unavailable",
] as const;

const SessionFailure = Schema.Struct({
  message: Schema.String,
  /** Null for a failure whose cause this phone does not know. */
  reason: Schema.NullOr(
    Schema.Literals(FAILURE_REASONS).annotate({ identifier: "SessionFailureReason" }),
  ),
}).annotate({ identifier: "SessionFailure" });

const SignInMethodId = Schema.Literals(["browser", "github"]).annotate({
  identifier: "SignInMethodId",
});

/** A sent request nobody can say arrived. It stays until the person acknowledges it. */
const DeliveryUnknown = Schema.Struct({
  environmentId: Schema.String,
  message: Schema.String,
  label: Schema.String,
  /** False until the machine is synchronized again. */
  enabled: Schema.Boolean,
}).annotate({ identifier: "DeliveryUnknown" });

/** The buttons that are the same in every phase, and the titles over why one did not work. */
const SessionWords = Schema.Struct({
  retry: Schema.String,
  cancel: Schema.String,
  done: Schema.String,
  signOut: Schema.String,
  /** Between the ways to sign in and the way without a Hub. */
  or: Schema.String,
  addMachine: Schema.String,
  notReached: Schema.String,
  notCancelled: Schema.String,
  notSignedOut: Schema.String,
  notConfirmed: Schema.String,
}).annotate({ identifier: "SessionWords" });

/** The same for the list of machines. */
const MachinesWords = Schema.Struct({
  leave: Schema.String,
  refresh: Schema.String,
  retry: Schema.String,
  notLeft: Schema.String,
  notRefreshed: Schema.String,
  notConnected: Schema.String,
  notReached: Schema.String,
}).annotate({ identifier: "MachinesWords" });

const MachineBlocker = Schema.Struct({
  code: Schema.Literals(HUB_MACHINE_BLOCKERS).annotate({ identifier: "MachineBlockerCode" }),
  message: Schema.String,
}).annotate({ identifier: "MachineBlocker" });

const HubMachineRow = Schema.Struct({
  ...MachineRow.fields,
  /** `id` is the machine's node id; every reference to it names both. */
  environmentId: Schema.String,
  online: Schema.Boolean,
  /** How far this phone trusts the machine's identity; null until it has looked. */
  trust: Schema.NullOr(
    Schema.Literals([
      "not-required",
      "unknown",
      "unverified",
      "account-trusted",
      "verified",
      "identity-conflict",
    ]).annotate({ identifier: "Trust" }),
  ),
  /** Why it cannot be used, or null. */
  blocker: Schema.NullOr(MachineBlocker),
}).annotate({ identifier: "MachineRow" });

// Who may use a Hub machine is managed elsewhere, and the Hub's list is not this phone's to edit.
const {
  accessFooter: _accessFooter,
  forget: _forget,
  forgetFooter: _forgetFooter,
  ...pageFields
} = MachinePage.fields;
const HubMachinePage = Schema.Struct({
  ...pageFields,
  blocker: Schema.NullOr(MachineBlocker),
  /** Whether the page leads to `hub.security`. */
  securityEnabled: Schema.Boolean,
}).annotate({ identifier: "MachinePage" });

const Identity = Schema.Struct({
  title: Schema.String,
  fingerprint: Schema.String,
  safetyNumber: Schema.String,
}).annotate({ identifier: "Identity" });

const VerificationPath = Schema.Literals(["approval", "recovery"]).annotate({
  identifier: "VerificationPath",
});

const Approval = Schema.Struct({
  title: Schema.String,
  detail: Schema.String,
  /** The button that asks the machine for approval; null once it was asked. */
  requestLabel: Schema.NullOr(Schema.String),
  scanLabel: Schema.String,
  /** The code can be scanned only after approval was requested. */
  canScan: Schema.Boolean,
}).annotate({ identifier: "Approval" });

const SecurityAction = Schema.Struct({
  id: Schema.Literals([
    /** Opens `hub.verification`. */
    "verify",
    "connect-unencrypted",
    "forget-identity",
  ]).annotate({ identifier: "SecurityActionId" }),
  label: Schema.String,
  destructive: Schema.Boolean,
  /** Whether it is the way out of the `situation`. */
  primary: Schema.Boolean,
  /** Asked before it runs. */
  confirm: Schema.NullOr(Confirmation),
}).annotate({ identifier: "SecurityAction" });

const CEREMONY_ERRORS = [
  /** The screen shows no such step now, or is closed. */
  "not-offered",
  /** The number the person compared is not the one the machine shows now. */
  "number-changed",
  /** Nothing was changed. */
  "failed",
  /** It was saved, and the machine is not connected again yet. */
  "not-connected",
] as const;

export const hubContract = defineFeature("hub", {
  topics: {
    /** The account on the Hub: signed in or not, and what the person can do about it. */
    session: topic({
      params: Empty,
      state: Schema.Struct({
        phase: Schema.Literals([
          /** The saved sign-in is still being read or checked. */
          "starting",
          /** No Hub in this build, or no key or storage to sign in with: `unavailableReason`. */
          "unavailable",
          /** The Hub does not answer. A saved sign-in is kept. */
          "unreachable",
          "signed-out",
          /** Signed out, and nobody has an account on this Hub yet. */
          "first-run",
          "signing-in",
          "signed-in",
          /** The Hub ended the session; signing in again continues. */
          "session-expired",
          "signing-out",
        ]).annotate({ identifier: "SessionPhase" }),
        unavailableReason: Schema.NullOr(
          Schema.Literals(["not-configured", "device-security", "credential-storage"]).annotate({
            identifier: "UnavailableReason",
          }),
        ),
        /** For the screen that signs in. */
        title: Schema.String,
        detail: Schema.String,
        /** For the account's page. */
        accountTitle: Schema.String,
        accountDetail: Schema.String,
        account: Schema.NullOr(
          Schema.Struct({
            displayName: Schema.String,
            role: Schema.NullOr(Schema.String),
          }).annotate({ identifier: "Account" }),
        ),
        status: Schema.NullOr(Status),
        failure: Schema.NullOr(SessionFailure),
        /** The buttons that sign in, in order; empty when none applies. */
        signInMethods: Schema.Array(
          Schema.Struct({ id: SignInMethodId, label: Schema.String }).annotate({
            identifier: "SignInMethod",
          }),
        ),
        /** The account page's button to the screen that signs in; null when it has nothing to do there. */
        signInLabel: Schema.NullOr(Schema.String),
        canCancel: Schema.Boolean,
        canRetry: Schema.Boolean,
        /** False while signing out is under way. */
        canSignOut: Schema.Boolean,
        /** Asked before signing out; null when nobody is signed in. */
        signOut: Schema.NullOr(Confirmation),
        deliveryUnknown: Schema.NullOr(DeliveryUnknown),
        words: SessionWords,
      }),
      lists: {},
    }),
    /** The machines on the Hub. The Hub is asked for them more often while this is open. */
    machines: topic({
      params: Empty,
      state: Schema.Struct({
        phase: Schema.Literals([
          "starting",
          "unavailable",
          "unreachable",
          "signed-out",
          "busy",
          "ready",
        ]).annotate({ identifier: "MachinesPhase" }),
        title: Schema.String,
        /** The connection to the machine in use. */
        status: Schema.NullOr(Status),
        /** Whether a machine that is not among the rows may still turn up. */
        loading: Schema.Boolean,
        /** Shown in place of rows. */
        empty: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            message: Schema.String,
            /** The button under it, or null: `sign-in` opens the sign-in, `retry` runs `retrySession`. */
            action: Schema.NullOr(
              Schema.Struct({
                id: Schema.Literals(["sign-in", "retry"]).annotate({ identifier: "EmptyActionId" }),
                label: Schema.String,
              }).annotate({ identifier: "EmptyAction" }),
            ),
          }).annotate({ identifier: "EmptyMachines" }),
        ),
        canRefresh: Schema.Boolean,
        /** Whether a machine is in use that `leaveMachine` can leave. */
        canLeave: Schema.Boolean,
        /** Whether the connection to the machine in use failed for good. */
        canRetry: Schema.Boolean,
        words: MachinesWords,
      }),
      lists: { rows: list(HubMachineRow) },
    }),
    /** One Hub machine's page; null when the Hub does not list it. */
    machine: topic({
      params: Node,
      state: Schema.Struct({
        loading: Schema.Boolean,
        page: Schema.NullOr(HubMachinePage),
        iconChoices: Schema.Array(IconChoice),
      }),
      lists: {},
    }),
    /** What protects the connection to one machine, and what to do when something is wrong. */
    security: topic({
      params: Node,
      state: Schema.Struct({
        loading: Schema.Boolean,
        /** Shown in place of everything else, when it is not null. */
        unavailable: Schema.NullOr(Schema.String),
        machineLabel: Schema.String,
        channel: Schema.Struct({
          /** Whether nobody but the machine can read it: what may be drawn as good. */
          encrypted: Schema.Boolean,
          symbol: Schema.String,
          label: Schema.String,
          message: Schema.String,
        }).annotate({ identifier: "Channel" }),
        /** An identity this phone did not expect. Above the actions, always. */
        situation: Schema.NullOr(Notice),
        /** Stays while this phone has verified no machine on the Hub. It cannot be dismissed. */
        unverifiedHub: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            message: Schema.String,
            /** The button in the warning; it is not among `actions` then. */
            action: Schema.NullOr(SecurityAction),
          }).annotate({ identifier: "UnverifiedHub" }),
        ),
        actions: Schema.Array(SecurityAction),
        diagnosticsCaption: Schema.String,
      }),
      lists: {
        diagnostics: list(
          Schema.Struct({ id: Schema.String, label: Schema.String, count: Schema.Int }).annotate({
            identifier: "Diagnostic",
          }),
        ),
      },
    }),
    /**
     * Verifying one machine. While it is open the machine stays connected as
     * far as the ceremony needs; closing it forgets what was entered.
     *
     * It carries the safety number, which is only ever shown: never log it.
     */
    verification: topic({
      params: Node,
      state: Schema.Struct({
        loading: Schema.Boolean,
        /** Shown in place of everything else, when it is not null. */
        unavailable: Schema.NullOr(Schema.String),
        path: VerificationPath,
        title: Schema.String,
        machineLabel: Schema.NullOr(Schema.String),
        message: Schema.String,
        messageTone: Schema.Literals(["neutral", "success", "warning"]).annotate({
          identifier: "MessageTone",
        }),
        busy: Schema.Boolean,
        error: Schema.NullOr(Schema.String),
        /** The button to the other path, or null while there is no choice. */
        switchPathLabel: Schema.NullOr(Schema.String),
        approval: Schema.NullOr(Approval),
        /** Withdraws the request; null while there is none. */
        cancelRequestLabel: Schema.NullOr(Schema.String),
        /** The whole number to compare, in this order. */
        safetyNumber: Schema.NullOr(
          Schema.Struct({
            groups: Schema.Array(Schema.String),
            value: Schema.String,
            caption: Schema.String,
          }).annotate({ identifier: "SafetyNumber" }),
        ),
        /** The identity verified before and the one presented now, side by side. */
        identities: Schema.Array(Identity),
        fingerprint: Schema.NullOr(
          Schema.Struct({
            placeholder: Schema.String,
            value: Schema.String,
            error: Schema.NullOr(Schema.String),
          }).annotate({ identifier: "FingerprintEntry" }),
        ),
        comparison: Schema.NullOr(
          Schema.Struct({
            /** The sentence the person agrees to. */
            affirmation: Schema.String,
            acknowledged: Schema.Boolean,
          }).annotate({ identifier: "Comparison" }),
        ),
        /** The button that verifies the machine. There is none before the comparison. */
        confirmLabel: Schema.NullOr(Schema.String),
        notes: Schema.Array(Schema.String),
      }),
      lists: {},
    }),
  },
  commands: {
    /** Signs in on the Hub's page. Answers once signed in; cancelling it closes the page. */
    signIn: command({
      payload: Schema.Struct({ method: SignInMethodId }),
      result: Schema.Struct({ displayName: Schema.String }),
      errors: [
        "unavailable",
        "busy",
        /** The person closed the page, or `cancelSignIn` did. */
        "closed",
        "failed",
        ...FAILURE_REASONS,
      ],
    }),
    /** Closes a sign-in under way, whoever started it. */
    cancelSignIn: command({ payload: Empty, result: Empty }),
    /** Ends the session on this phone even when the Hub does not answer. Nothing without one. */
    signOut: command({ payload: Empty, result: Empty }),
    /** Asks an unreachable Hub, or a locked phone, again. */
    retrySession: command({ payload: Empty, result: Empty }),
    acknowledgeDelivery: command({
      payload: Schema.Struct({ environmentId: Schema.String }),
      result: Empty,
    }),
    refreshMachines: command({ payload: Empty, result: Empty }),
    /**
     * Runs one of the actions the machine's page offers now, other than those
     * with a screen. `verify` connects the machine for `hub.security`, which
     * opens next.
     */
    runMachineAction: command({
      payload: Schema.Struct({ ...NodeReference, action: MachineActionId }),
      result: Empty,
      errors: ["not-allowed", "failed"],
    }),
    /** Connects a machine the Chats tab lists as not verified, for `hub.security`, which opens next. */
    prepareSecurity: command({ payload: Node, result: Empty, errors: ["not-allowed"] }),
    /** Leaves the machine in use; its chats stay listed. */
    leaveMachine: command({ payload: Empty, result: Empty }),
    /** Connects the machine in use again after it failed. */
    retryMachine: command({ payload: Empty, result: Empty }),
    /** Renames it for everybody who can reach it. */
    renameMachine: command({
      payload: Schema.Struct({ ...NodeReference, label: Schema.String }),
      result: Empty,
      errors: ["not-allowed", "failed"],
    }),
    setMachineIcon: command({
      payload: Schema.Struct({ ...NodeReference, kind: Schema.NullOr(MachineKind) }),
      result: Empty,
      errors: ["not-allowed", "failed"],
    }),
    /** Runs `connect-unencrypted` or `forget-identity`, after the person confirmed it. */
    runSecurityAction: command({
      payload: Schema.Struct({
        ...NodeReference,
        action: Schema.Literals(["connect-unencrypted", "forget-identity"]).annotate({
          identifier: "SecurityDecision",
        }),
      }),
      result: Empty,
      errors: ["not-offered", "failed"],
    }),
    chooseVerificationPath: command({
      payload: Schema.Struct({ ...NodeReference, path: VerificationPath }),
      result: Empty,
      errors: CEREMONY_ERRORS,
    }),
    requestApproval: command({ payload: Node, result: Empty, errors: CEREMONY_ERRORS }),
    cancelApprovalRequest: command({ payload: Node, result: Empty, errors: CEREMONY_ERRORS }),
    /** Verifies the machine with the text of the approval code it shows, then connects it anew. */
    approveWithCode: command({
      payload: Schema.Struct({ ...NodeReference, code: Schema.String }),
      result: Empty,
      errors: CEREMONY_ERRORS,
    }),
    enterFingerprint: command({
      payload: Schema.Struct({ ...NodeReference, fingerprint: Schema.String }),
      result: Empty,
      errors: CEREMONY_ERRORS,
    }),
    /** The person says, or takes back, that every group is the same. */
    acknowledgeComparison: command({
      payload: Schema.Struct({
        ...NodeReference,
        /** `safetyNumber.value` as the screen showed it when the person answered. */
        safetyNumber: Schema.String,
        acknowledged: Schema.Boolean,
      }),
      result: Empty,
      errors: CEREMONY_ERRORS,
    }),
    /** Verifies the machine after the comparison, then connects it anew. */
    confirmVerification: command({ payload: Node, result: Empty, errors: CEREMONY_ERRORS }),
    /**
     * The person closes the ceremony without verifying: the warning about an
     * identity this phone did not expect counts as seen. A view that merely
     * goes away does not send it.
     */
    dismissVerification: command({ payload: Node, result: Empty }),
  },
});
