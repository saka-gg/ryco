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
  /** The way to `settings.page` `hub`, and the title over it. */
  hub: Schema.String,
  hubDomain: Schema.String,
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

/** The machine's entry on the Hub, and taking it off the Hub for everybody. */
const Enrollment = Schema.Struct({
  title: Schema.String,
  idLabel: Schema.String,
  platform: Schema.String,
  copyLabel: Schema.String,
  revokeLabel: Schema.String,
  /** What revoking does, or why it is not possible. */
  detail: Schema.String,
  /** Asked before it runs; null when this person cannot revoke it. */
  question: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      subjectPrompt: Schema.String,
      /** The machine the question is about, as the Hub names it. */
      facts: Schema.Array(
        Schema.Struct({
          label: Schema.String,
          value: Schema.String,
          isIdentifier: Schema.Boolean,
        }).annotate({ identifier: "RevokeFact" }),
      ),
      consequences: Schema.Array(Schema.String),
      confirmLabel: Schema.String,
      pendingLabel: Schema.String,
      cancelLabel: Schema.String,
      /** In place of `cancelLabel` once trying again cannot help. */
      dismissLabel: Schema.String,
      doneLabel: Schema.String,
      /** For a request whose answer never came: nobody knows whether it is revoked. */
      unanswered: Schema.String,
    }).annotate({ identifier: "RevokeQuestion" }),
  ),
}).annotate({ identifier: "Enrollment" });

const HubMachinePage = Schema.Struct({
  ...pageFields,
  enrollment: Enrollment,
  blocker: Schema.NullOr(MachineBlocker),
  /** Whether the page leads to `hub.security`. */
  securityEnabled: Schema.Boolean,
  renameNote: Schema.String,
  accessTitle: Schema.String,
  securityTitle: Schema.String,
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

const AccountStatus = Schema.Struct({
  label: Schema.String,
  tone: Schema.Literals(HOSTED_TONES).annotate({ identifier: "Tone" }),
}).annotate({ identifier: "AccountStatus" });

const AccountItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  status: Schema.NullOr(AccountStatus),
  /** What an owner compares with the device itself; shown when the item is opened. */
  facts: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      value: Schema.String,
      isFingerprint: Schema.Boolean,
    }).annotate({ identifier: "AccountFact" }),
  ),
  rename: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      title: Schema.String,
      message: Schema.String,
      maxLength: Schema.Int,
      isEnabled: Schema.Boolean,
    }).annotate({ identifier: "AccountItemRename" }),
  ),
  remove: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      isEnabled: Schema.Boolean,
      /** Asked before it runs; null when `removeAccountItem` opens the `prompt`, which asks. */
      confirm: Schema.NullOr(Confirmation),
    }).annotate({ identifier: "AccountItemRemove" }),
  ),
}).annotate({ identifier: "AccountItem" });

const AccountSection = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.NullOr(Schema.String),
  footnote: Schema.String,
  /** Shown in place of items. */
  empty: Schema.NullOr(Schema.String),
  items: Schema.Array(AccountItem),
  /** Each opens the `prompt`. */
  rows: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      destructive: Schema.Boolean,
      isEnabled: Schema.Boolean,
    }).annotate({ identifier: "AccountRow" }),
  ),
}).annotate({ identifier: "AccountSection" });

const AccountPrompt = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  message: Schema.String,
  /** A standing warning about the action itself. */
  notice: Schema.NullOr(Schema.String),
  /** What was entered is never part of the state: `isEmpty` says whether the core has any. */
  fields: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      placeholder: Schema.String,
      isSecret: Schema.Boolean,
      keyboard: Schema.Literals(["default", "email-address", "number-pad"]).annotate({
        identifier: "AccountKeyboard",
      }),
      maxLength: Schema.Int,
      isEmpty: Schema.Boolean,
    }).annotate({ identifier: "AccountField" }),
  ),
  /** Goes up when the core emptied a field, as after a refused code. */
  clears: Schema.Int,
  /** What an authenticator app is set up with. A secret: only ever shown. */
  setup: Schema.NullOr(
    Schema.Struct({
      /** The text of the code to scan; null when it cannot be drawn. */
      code: Schema.NullOr(Schema.String),
      codeLabel: Schema.String,
      /** In place of the code. */
      noCode: Schema.String,
      key: Schema.String,
      keyLabel: Schema.String,
      copyLabel: Schema.String,
    }).annotate({ identifier: "AuthenticatorSetup" }),
  ),
  error: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  /** Null once it is done and `message` says how it went. */
  submit: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      destructive: Schema.Boolean,
      isEnabled: Schema.Boolean,
    }).annotate({ identifier: "AccountSubmit" }),
  ),
  dismissLabel: Schema.String,
  /** Stops waiting; null unless something is under way. */
  cancelLabel: Schema.NullOr(Schema.String),
}).annotate({ identifier: "AccountPrompt" });

const AccountPage = Schema.Struct({
  loading: Schema.Boolean,
  sections: Schema.Array(AccountSection),
  /** Drawn last, below this phone's own rows. */
  deleteAccount: Schema.NullOr(AccountSection),
  error: Schema.NullOr(Schema.String),
  messages: Schema.Array(Schema.String),
  /** The button that asks the Hub again; null when nothing is out of date. */
  retryLabel: Schema.NullOr(Schema.String),
  /** New codes the person has not confirmed to have saved. */
  recoveryCodes: Schema.NullOr(
    Schema.Struct({ codes: Schema.Array(Schema.String), label: Schema.String }).annotate({
      identifier: "RecoveryCodes",
    }),
  ),
  prompt: Schema.NullOr(AccountPrompt),
  words: Schema.Struct({
    /** Beside a section's `status`. */
    status: Schema.String,
    codesTitle: Schema.String,
    codesNote: Schema.String,
    copyCodes: Schema.String,
    showDetails: Schema.String,
    hideDetails: Schema.String,
    /** What an item's menu is called; its `title` follows. */
    options: Schema.String,
    save: Schema.String,
    cancel: Schema.String,
  }).annotate({ identifier: "AccountWords" }),
});
export type AccountPageState = typeof AccountPage.Type;

const PromptEntry = Schema.Struct({
  prompt: Schema.String,
  texts: Schema.Array(
    Schema.Struct({ id: Schema.String, text: Schema.String }).annotate({
      identifier: "AccountText",
    }),
  ),
});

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
    /**
     * How the account signs in, and its devices. Asks the Hub when it opens.
     *
     * It can carry new recovery codes and the key for an authenticator app: never log it.
     */
    account: topic({ params: Empty, state: AccountPage, lists: {} }),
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
        missing: Notice,
      }),
      lists: { rows: list(HubMachineRow) },
    }),
    /** One Hub machine's page; null when the Hub does not list it. */
    machine: topic({
      params: Node,
      state: Schema.Struct({
        loading: Schema.Boolean,
        page: Schema.NullOr(HubMachinePage),
        missing: Notice,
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
        machineTitle: Schema.String,
        diagnosticsTitle: Schema.String,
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
          Schema.Struct({
            id: Schema.String,
            label: Schema.String,
            count: Schema.Int,
            attempts: Schema.String,
          }).annotate({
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
        words: Schema.Struct({
          notTaken: Schema.String,
          close: Schema.String,
          noCamera: Schema.String,
          copyNumber: Schema.String,
          notClosed: Schema.String,
          requesting: Schema.String,
          verifying: Schema.String,
        }).annotate({ identifier: "VerificationWords" }),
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
            label: Schema.String,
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
    refreshAccount: command({ payload: Empty, result: Empty }),
    /** Opens the `prompt` behind a row of `hub.account`. */
    openAccountPrompt: command({
      payload: Schema.Struct({ row: Schema.String }),
      result: Empty,
      errors: ["not-offered"],
    }),
    /** What was entered so far: the core decides whether it is enough. */
    editAccountPrompt: command({ payload: PromptEntry, result: Empty }),
    /** Starts it. How it went is said in the `prompt`, which closes when there is nothing to say. */
    submitAccountPrompt: command({
      payload: PromptEntry,
      result: Empty,
      errors: ["not-offered"],
    }),
    /** Closes it, or stops waiting while something is under way. */
    dismissAccountPrompt: command({
      payload: Schema.Struct({ prompt: Schema.String }),
      result: Empty,
    }),
    removeAccountItem: command({
      payload: Schema.Struct({ item: Schema.String }),
      result: Empty,
      errors: ["not-offered", "failed"],
    }),
    renameAccountItem: command({
      payload: Schema.Struct({ item: Schema.String, label: Schema.String }),
      result: Empty,
      errors: ["not-offered", "failed"],
    }),
    /** The person says they saved the new recovery codes. They are not shown again. */
    dismissRecoveryCodes: command({ payload: Empty, result: Empty }),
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
    /**
     * Takes the machine off the Hub for every account, after the person
     * confirmed the page's `question`. It cannot be undone.
     */
    revokeMachine: command({
      payload: Node,
      /** What to say about it: the list may still show the machine for a moment. */
      result: Schema.Struct({ notice: Schema.String }),
      errors: [
        "not-allowed",
        /** Nothing was changed; it can be tried again. */
        "failed",
        /** It is gone already, or nobody knows whether it is: do not ask again. */
        "settled",
      ],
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
