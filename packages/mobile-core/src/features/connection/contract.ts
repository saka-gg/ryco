import { ENVIRONMENT_MACHINE_KINDS } from "@ryco/contracts/environment";
import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { CONNECTION_DISPLAY_STATES } from "./model/connectionRows.ts";
import { MACHINE_ACTION_IDS } from "./model/machinesSheetModel.ts";
import { PAIRING_STEPS } from "./model/pairingFlow.ts";

/** One paired machine and how its connection stands. */
const Machine = Schema.Struct({
  /** The machine's environment id. */
  id: Schema.String,
  label: Schema.String,
  /** Host and port, for telling two machines with one name apart. */
  address: Schema.String,
  status: Schema.Literals(CONNECTION_DISPLAY_STATES),
  statusLabel: Schema.String,
  /** One plain sentence on why it is not connected. */
  statusDetail: Schema.NullOr(Schema.String),
  /** The machine turned this phone's credential down; pairing again fixes it. */
  needsPairing: Schema.Boolean,
  switchedOff: Schema.Boolean,
  /** What this phone may do there; null until the machine has said. */
  role: Schema.NullOr(Schema.Literals(["client", "owner"])),
}).annotate({ identifier: "Machine" });

const MachineReference = Schema.Struct({ environmentId: Schema.String });

/** What the person is asked before this phone connects anywhere new. */
const PairingPrompt = Schema.Struct({
  /** Confirming and cancelling name it. Every new question has another. */
  id: Schema.String,
  host: Schema.String,
  /** The whole address that is contacted, with its scheme. */
  address: Schema.String,
  reach: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  confirmLabel: Schema.String,
  /** The saved machine's address this replaces, when it would. */
  previousAddress: Schema.NullOr(Schema.String),
}).annotate({ identifier: "PairingPrompt" });

const PairingMethodId = Schema.Literals(["url", "lan", "tailscale"]).annotate({
  identifier: "PairingMethodId",
});
/** One way to enter a machine by hand. */
const PairingMethod = Schema.Struct({
  id: PairingMethodId,
  title: Schema.String,
  detail: Schema.String,
}).annotate({ identifier: "PairingMethod" });

export const MachineKind = Schema.Literals(ENVIRONMENT_MACHINE_KINDS).annotate({
  identifier: "MachineKind",
});
const MachineTone = Schema.Literals(["connected", "connecting", "offline"]).annotate({
  identifier: "MachineTone",
});
export const MachineActionId = Schema.Literals(MACHINE_ACTION_IDS).annotate({
  identifier: "MachineActionId",
});

/** A machine in the Machines list: it identifies and selects, its page acts. */
export const MachineRow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: MachineKind,
  tone: MachineTone,
  /** The detail line's first words, in the warning color while connecting. */
  status: Schema.String,
  statusConnecting: Schema.Boolean,
  /** The rest of the line, with its leading separator. */
  detailRest: Schema.String,
  notice: Schema.NullOr(Schema.String),
  hint: Schema.NullOr(Schema.String),
  dimmed: Schema.Boolean,
  selected: Schema.Boolean,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "MachineRow" });

const MachineAction = Schema.Struct({
  id: MachineActionId,
  label: Schema.String,
  /** An SF Symbol. */
  symbol: Schema.String,
  /** An unavailable action keeps its place, dimmed. */
  enabled: Schema.Boolean,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "MachineAction" });

const MachineFact = Schema.Struct({
  label: Schema.String,
  /** The text on the right, or null for a switch or a plain action. */
  value: Schema.NullOr(Schema.String),
  /** The switch's position, or null when the row has none. */
  isOn: Schema.NullOr(Schema.Boolean),
  enabled: Schema.Boolean,
  /** What the row or its switch runs. */
  action: Schema.NullOr(MachineActionId),
}).annotate({ identifier: "MachineFact" });

export const Confirmation = Schema.Struct({
  title: Schema.String,
  message: Schema.String,
  confirmLabel: Schema.String,
}).annotate({ identifier: "Confirmation" });

/** One machine's page. */
export const MachinePage = Schema.Struct({
  label: Schema.String,
  kind: MachineKind,
  tone: MachineTone,
  dimmed: Schema.Boolean,
  statusLine: Schema.String,
  hint: Schema.NullOr(Schema.String),
  notices: Schema.Array(Schema.String),
  /** Always four, in this order. */
  actions: Schema.Array(MachineAction),
  connection: Schema.Array(MachineFact),
  connectionFooter: Schema.NullOr(Schema.String),
  /** What the rows to its settings pages say on the right. */
  providersSummary: Schema.String,
  agentsSummary: Schema.String,
  systemSummary: Schema.String,
  settingsFooter: Schema.NullOr(Schema.String),
  accessFooter: Schema.String,
  renameEnabled: Schema.Boolean,
  /** The owner's choice of icon; null lets the machine decide. */
  icon: Schema.NullOr(MachineKind),
  iconLabel: Schema.String,
  iconEditable: Schema.Boolean,
  iconFooter: Schema.NullOr(Schema.String),
  /** Asked before it is forgotten; null when it cannot be. */
  forget: Schema.NullOr(Confirmation),
  forgetFooter: Schema.String,
}).annotate({ identifier: "MachinePage" });

export const IconChoice = Schema.Struct({
  /** Null is "Automatic". */
  kind: Schema.NullOr(MachineKind),
  label: Schema.String,
}).annotate({ identifier: "IconChoice" });

/** A machine's pairing link or paired client, as its owner manages it. */
const AccessRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  note: Schema.NullOr(Schema.String),
  /** "This device", "Connected"; null for a link. */
  status: Schema.NullOr(Schema.String),
  live: Schema.Boolean,
  /** Whether `readPairingLink` answers for it. */
  canShare: Schema.Boolean,
  /** Asked before it is revoked; null when this phone may not. */
  revoke: Schema.NullOr(Confirmation),
}).annotate({ identifier: "AccessRow" });

const AccessEndpoint = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  hint: Schema.String,
  address: Schema.String,
  status: Schema.String,
  tone: Schema.Literals(["available", "unavailable", "unknown"]).annotate({
    identifier: "EndpointTone",
  }),
}).annotate({ identifier: "AccessEndpoint" });

const Unavailable = Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
  identifier: "Unavailable",
});

const EndpointChoice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  hint: Schema.String,
}).annotate({ identifier: "EndpointChoice" });

const CodeReference = Schema.Struct({
  environmentId: Schema.String,
  /** The address the code is shared under; null takes the machine's default. */
  endpointId: Schema.NullOr(Schema.String),
});

const PAIR_ERRORS = [
  "invalid-link",
  "unreachable",
  "timed-out",
  "not-a-machine",
  "refused",
  "failed",
  "not-stored",
  /** The machine is saved under another address: `connection.pairing` asks about it. */
  "needs-confirmation",
  "busy",
  /** Cancelled, or answered already. */
  "closed",
] as const;

const ACCESS_ERRORS = ["failed"] as const;

export const connectionContract = defineFeature("connection", {
  topics: {
    /** Stable labels shared by these screens. Only sent again on a language change. */
    texts: topic({
      params: Empty,
      state: Schema.Struct({
        pairDirect: Schema.String,
        pairMachine: Schema.String,
        refreshFailed: Schema.String,
        openMachine: Schema.String,
        readFailed: Schema.String,
        pairFailed: Schema.String,
        cancelFailed: Schema.String,
        previous: Schema.String,
        replacement: Schema.String,
        address: Schema.String,
        cancel: Schema.String,
        typeInstead: Schema.String,
        pairingURL: Schema.String,
        lanHost: Schema.String,
        tailscaleHost: Schema.String,
        code: Schema.String,
        codeHint: Schema.String,
        pair: Schema.String,
        pairing: Schema.String,
        scan: Schema.String,
        scanHint: Schema.String,
        noCamera: Schema.String,
        cancelScan: Schema.String,
        permission: Schema.String,
        openSettings: Schema.String,
        camera: Schema.String,
        renameHint: Schema.String,
        access: Schema.String,
        pairingClients: Schema.String,
        danger: Schema.String,
        forget: Schema.String,
        connection: Schema.String,
        settings: Schema.String,
        providers: Schema.String,
        agents: Schema.String,
        work: Schema.String,
        system: Schema.String,
        appearance: Schema.String,
        name: Schema.String,
        deviceIcon: Schema.String,
        machineName: Schema.String,
        save: Schema.String,
        rename: Schema.String,
        iconHint: Schema.String,
        pairingAndClients: Schema.String,
        links: Schema.String,
        linkHint: Schema.String,
        addDevice: Schema.String,
        addDeviceHint: Schema.String,
        share: Schema.String,
        copyLink: Schema.String,
        revoking: Schema.String,
        revoke: Schema.String,
        clients: Schema.String,
        removing: Schema.String,
        remove: Schema.String,
        removeOthers: Schema.String,
        network: Schema.String,
        networkAccess: Schema.String,
        tailscale: Schema.String,
        on: Schema.String,
        off: Schema.String,
        codeMayWork: Schema.String,
        createFailed: Schema.String,
        another: Schema.String,
        done: Schema.String,
        phone: Schema.String,
        computer: Schema.String,
        showFailed: Schema.String,
        reach: Schema.String,
        retry: Schema.String,
        creating: Schema.String,
        newCode: Schema.String,
        noQR: Schema.String,
        shareLink: Schema.String,
        copyAddress: Schema.String,
        copyCode: Schema.String,
        scanInstructions: Schema.String,
        desktopInstructions: Schema.String,
        optionalName: Schema.String,
        nameExample: Schema.String,
        deviceName: Schema.String,
        namedCode: Schema.String,
      }),
      lists: {},
    }),
    /** The paired machines and whether the app has any. */
    status: topic({
      params: Empty,
      state: Schema.Struct({
        /** `starting` until the saved machines have been read. */
        phase: Schema.Literals(["starting", "no-machines", "ready"]).annotate({
          identifier: "Phase",
        }),
        online: Schema.Boolean,
      }),
      lists: { machines: list(Machine) },
    }),
    /**
     * The screen that adds a machine: its form, and the one pairing under way.
     * It never carries the link's token.
     */
    pairing: topic({
      params: Schema.Struct({
        /** A saved machine to pair again; the form starts with its address. */
        repairEnvironmentId: Schema.NullOr(Schema.String),
      }),
      state: Schema.Struct({
        step: Schema.Literals(PAIRING_STEPS).annotate({ identifier: "PairingStep" }),
        prompt: Schema.NullOr(PairingPrompt),
        error: Schema.NullOr(Schema.String),
        notice: Schema.NullOr(Schema.String),
        canCancel: Schema.Boolean,
        /** Under the title. */
        intro: Schema.String,
        methods: Schema.Array(PairingMethod),
        initialMethod: PairingMethodId,
        initialHost: Schema.String,
      }),
      lists: {},
    }),
    /** The Machines list. */
    machines: topic({
      params: Empty,
      state: Schema.Struct({
        loading: Schema.Boolean,
        title: Schema.String,
        emptyTitle: Schema.String,
        emptyDetail: Schema.String,
        footer: Schema.String,
      }),
      lists: { rows: list(MachineRow) },
    }),
    /** One machine's page; null when it is not saved here (any more). */
    machine: topic({
      params: MachineReference,
      state: Schema.Struct({
        loading: Schema.Boolean,
        page: Schema.NullOr(MachinePage),
        iconChoices: Schema.Array(IconChoice),
      }),
      lists: {},
    }),
    /** Who may use a machine: its pairing links and clients, and where it can be reached. */
    access: topic({
      params: MachineReference,
      state: Schema.Struct({
        title: Schema.String,
        subtitle: Schema.String,
        known: Schema.Boolean,
        /** Why links and clients cannot be managed from here, or null. */
        unavailable: Schema.NullOr(Unavailable),
        /** A row in place of missing links, or null. */
        linksStatus: Schema.NullOr(Schema.String),
        clientsStatus: Schema.NullOr(Schema.String),
        loading: Schema.Boolean,
        /** Asked before every other client is removed; null when there is none. */
        removeOthers: Schema.NullOr(Confirmation),
        networkSummary: Schema.NullOr(Schema.String),
        tailscaleHttps: Schema.NullOr(Schema.Boolean),
        endpointsStatus: Schema.NullOr(Schema.String),
        networkFootnote: Schema.String,
      }),
      lists: {
        links: list(AccessRow),
        clients: list(AccessRow),
        endpoints: list(AccessEndpoint),
      },
    }),
    /** The one code this phone made for another device. `readDeviceCode` has the code itself. */
    deviceCode: topic({
      params: CodeReference,
      state: Schema.Struct({
        title: Schema.String,
        detail: Schema.String,
        /** Whether another device can reach the machine at all. */
        reachable: Schema.Boolean,
        step: Schema.Literals(["none", "creating", "live", "dead", "joined"]).annotate({
          identifier: "DeviceCodeStep",
        }),
        /** Changes with each code; `readDeviceCode` is asked again then. */
        codeId: Schema.NullOr(Schema.String),
        countdown: Schema.NullOr(Schema.String),
        deadTitle: Schema.NullOr(Schema.String),
        deadHint: Schema.NullOr(Schema.String),
        error: Schema.NullOr(Schema.String),
        selectedEndpointId: Schema.NullOr(Schema.String),
        choices: Schema.Array(EndpointChoice),
      }),
      lists: {},
    }),
  },
  commands: {
    /**
     * Pairs a machine directly from the link (or the text of its QR code) the
     * person entered, and connects it. Cancelling stops the wait, not a pairing
     * the machine already granted.
     */
    pair: command({
      payload: Schema.Struct({
        link: Schema.String,
        /** Empty keeps the machine's own name. */
        label: Schema.String,
      }),
      result: Schema.Struct({ environmentId: Schema.String, label: Schema.String }),
      errors: PAIR_ERRORS,
    }),
    /** The same from an address and a pairing code. */
    pairWithCode: command({
      payload: Schema.Struct({ host: Schema.String, code: Schema.String }),
      result: Schema.Struct({ environmentId: Schema.String, label: Schema.String }),
      errors: PAIR_ERRORS,
    }),
    /** Asks the person about a link this phone opened or scanned. Contacts nothing. */
    reviewPairing: command({
      payload: Schema.Struct({
        link: Schema.String,
        source: Schema.Literals(["opened", "scanned"]).annotate({ identifier: "PairingSource" }),
      }),
      result: Empty,
    }),
    /** The person's yes to the prompt shown, or another try after it failed. */
    confirmPairing: command({
      payload: Schema.Struct({ promptId: Schema.String }),
      result: Schema.Struct({ environmentId: Schema.String, label: Schema.String }),
      errors: PAIR_ERRORS,
    }),
    cancelPairing: command({
      payload: Schema.Struct({
        /** Null only clears a message. */
        promptId: Schema.NullOr(Schema.String),
      }),
      result: Empty,
    }),
    /** Drops the machine's connection and makes a new one. */
    reconnect: command({
      payload: MachineReference,
      result: Empty,
      errors: ["unreachable", "timed-out", "refused", "failed"],
    }),
    /** Runs one of the actions the machine's page offers now, other than those with a screen. */
    runMachineAction: command({
      payload: Schema.Struct({ environmentId: Schema.String, action: MachineActionId }),
      result: Empty,
      errors: ["not-allowed", "failed"],
    }),
    /** Changes the name this phone shows. */
    rename: command({
      payload: Schema.Struct({ environmentId: Schema.String, label: Schema.String }),
      result: Empty,
      errors: ["not-allowed"],
    }),
    setMachineIcon: command({
      payload: Schema.Struct({ environmentId: Schema.String, kind: Schema.NullOr(MachineKind) }),
      result: Empty,
      errors: ["not-allowed", "failed"],
    }),
    /** Forgets the machine: its credential, its saved record and its chats on this phone. */
    remove: command({ payload: MachineReference, result: Empty }),
    /** Makes a one-time code for another device, withdrawing the one on screen. */
    createDeviceCode: command({
      payload: Schema.Struct({
        environmentId: Schema.String,
        /** The device's name; empty leaves it out. */
        label: Schema.String,
      }),
      result: Empty,
      errors: ACCESS_ERRORS,
    }),
    /** The code on screen, for its QR code, the share sheet and the clipboard. */
    readDeviceCode: command({
      payload: CodeReference,
      result: Schema.Struct({
        code: Schema.String,
        /** In groups of four, as another computer types it. */
        groups: Schema.Array(Schema.String),
        link: Schema.NullOr(Schema.String),
        /** Null for an address a scanning device cannot reach. */
        qrLink: Schema.NullOr(Schema.String),
        address: Schema.NullOr(Schema.String),
      }),
      errors: ACCESS_ERRORS,
    }),
    /** Closes the sheet: a code nobody used stays listed under the pairing links. */
    closeDeviceCode: command({ payload: MachineReference, result: Empty }),
    readPairingLink: command({
      payload: Schema.Struct({ environmentId: Schema.String, linkId: Schema.String }),
      result: Schema.Struct({ link: Schema.String }),
      errors: ACCESS_ERRORS,
    }),
    revokePairingLink: command({
      payload: Schema.Struct({ environmentId: Schema.String, linkId: Schema.String }),
      result: Empty,
      errors: ACCESS_ERRORS,
    }),
    removeClient: command({
      payload: Schema.Struct({ environmentId: Schema.String, sessionId: Schema.String }),
      result: Empty,
      errors: ACCESS_ERRORS,
    }),
    removeOtherClients: command({
      payload: MachineReference,
      result: Schema.Struct({ notice: Schema.String }),
      errors: ACCESS_ERRORS,
    }),
  },
});
