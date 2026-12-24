import type { SavedEnvironmentRecord } from "@ryco/client-runtime/connection";
import {
  describeSavedEnvironmentFailure,
  savedEnvironmentFailureMessageFor,
} from "@ryco/client-runtime/connection/connectFailure";

import {
  CredentialNotStoredError,
  type AddSavedEnvironmentInput,
  type FoundMachine,
  type PairingGuards,
} from "../../../connection/environmentActions.ts";
import {
  InvalidPairingLinkError,
  readableAddress,
  readPairingLink,
  type PairingRequest,
} from "./pairingRequest.ts";

/**
 * Pairing with one machine at a time, from the link to the saved machine.
 *
 * - A link this phone opened and a code it scanned only ask: nothing contacts
 *   the address before the person confirmed it. A link typed or pasted and sent
 *   off with Pair is confirmed by that.
 * - The machine is asked who it is before it is given the token. When it says it
 *   is a machine saved under another address, the pairing stops there and asks
 *   again, naming both addresses. The approval holds for exactly that change.
 * - The token never leaves this module except to the machine.
 */

export type PairingSource = "opened" | "scanned" | "typed";

export const PAIRING_STEPS = [
  /** Nothing is asked: the form shows. */
  "idle",
  /** The person has to confirm the address. */
  "confirm",
  "connecting",
  /** The person has to confirm that a saved machine gets another address. */
  "confirm-address",
  "failed",
] as const;
export type PairingStep = (typeof PAIRING_STEPS)[number];

/** What the confirmation shows. */
export interface PairingPrompt {
  /** Confirming and cancelling name it, so an answer never reaches another request. */
  readonly id: string;
  readonly host: string;
  readonly address: string;
  readonly reach: string;
  readonly title: string;
  readonly detail: string;
  readonly confirmLabel: string;
  /** The address this would replace, when it would. */
  readonly previousAddress: string | null;
}

export interface PairingFlowState {
  readonly step: PairingStep;
  /** Null while idle and after a typed link failed, which goes back to the form. */
  readonly prompt: PairingPrompt | null;
  readonly error: string | null;
  /** Something to know that is no failure of this pairing. */
  readonly notice: string | null;
  /** False once the machine has the token: the pairing then ends by itself. */
  readonly canCancel: boolean;
}

export interface PairedMachine {
  readonly environmentId: string;
  readonly label: string;
}

export type PairingFailureCode =
  | "busy"
  | "closed"
  | "needs-confirmation"
  | "not-a-machine"
  | "not-stored"
  | "unreachable"
  | "timed-out"
  | "refused"
  | "failed";

export class PairingError extends Error {
  readonly code: PairingFailureCode;

  constructor(code: PairingFailureCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "PairingError";
    this.code = code;
  }
}

const IDLE: PairingFlowState = {
  step: "idle",
  prompt: null,
  error: null,
  notice: null,
  canCancel: false,
};

const BUSY = "Another pairing is running. Wait for it or cancel it first.";

/** The one address change the person approved. */
interface AddressChange {
  readonly environmentId: string;
  readonly from: string;
  readonly to: string;
}

interface Pending {
  readonly id: string;
  readonly source: PairingSource;
  readonly request: PairingRequest;
  readonly label: string;
  /** The change the prompt asks about, or the one already approved. */
  readonly change: AddressChange | null;
}

/** Thrown out of the pairing, before the machine was given anything. */
class AddressChangeError extends Error {
  readonly change: AddressChange;
  readonly label: string;

  constructor(change: AddressChange, label: string) {
    super("The machine is saved under another address.");
    this.change = change;
    this.label = label;
  }
}

export interface PairingFlowDependencies {
  readonly savedMachines: () => ReadonlyArray<SavedEnvironmentRecord>;
  readonly addSavedEnvironment: (
    input: AddSavedEnvironmentInput,
    guards: PairingGuards,
  ) => Promise<SavedEnvironmentRecord>;
  readonly newId: () => string;
}

const machineAt = (machines: ReadonlyArray<SavedEnvironmentRecord>, httpBaseUrl: string) =>
  machines.find((machine) => machine.httpBaseUrl === httpBaseUrl) ?? null;

function firstPrompt(pending: Pending, saved: SavedEnvironmentRecord | null): PairingPrompt {
  const { host, address, reach } = pending.request;
  const asks = { opened: "A link", scanned: "The scanned code", typed: "This link" }[
    pending.source
  ];
  return {
    id: pending.id,
    host,
    address,
    reach,
    title: "Pair with this machine?",
    detail:
      saved === null
        ? `${asks} asks this phone to connect here. Continue only if you know this machine.`
        : `${asks} asks this phone to pair again with ${saved.label}, which it already reaches here. Its saved key is replaced.`,
    confirmLabel: "Pair",
    previousAddress: null,
  };
}

function addressPrompt(pending: Pending, change: AddressChange, label: string): PairingPrompt {
  const { host, address, reach } = pending.request;
  return {
    id: pending.id,
    host,
    address,
    reach,
    title: `Change the address of ${label}?`,
    detail: `The machine at the new address says it is ${label}, which this phone already knows under another one. Continue only if you expect that: this phone will use the new address from now on.`,
    confirmLabel: "Change address",
    previousAddress: readableAddress(change.from),
  };
}

export function createPairingFlow(deps: PairingFlowDependencies) {
  const listeners = new Set<() => void>();
  let state = IDLE;
  let pending: Pending | null = null;
  /** The pairing under way. A cancelled one is let go of and no longer changes the state. */
  let active: { readonly id: string } | null = null;

  const publish = (next: PairingFlowState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  const ask = (step: "confirm" | "confirm-address", prompt: PairingPrompt) =>
    publish({ step, prompt, error: null, notice: null, canCancel: true });

  const end = () => {
    pending = null;
    active = null;
    publish(IDLE);
  };

  /** What was given names no machine: the form shows, and says so. */
  const refuse = ({ message }: InvalidPairingLinkError) => {
    pending = null;
    publish({ step: "failed", prompt: null, error: message, notice: null, canCancel: false });
  };

  function failureOf(
    error: unknown,
    stage: "identify" | "sign-in",
    request: PairingRequest,
  ): PairingError {
    if (error instanceof PairingError) return error;
    if (error instanceof CredentialNotStoredError) {
      return new PairingError("not-stored", "This phone could not save the machine's key.", error);
    }
    const { kind, message } = describeSavedEnvironmentFailure(error);
    if (kind === "unreachable" || kind === "timed-out") {
      return new PairingError(kind, savedEnvironmentFailureMessageFor(kind, request.host), error);
    }
    if (stage === "identify") {
      return new PairingError(
        "not-a-machine",
        `${request.host} answered, but not as a Ryco machine. Check the link.`,
        error,
      );
    }
    if ((error as { readonly status?: unknown }).status === 401) {
      return new PairingError(
        "refused",
        "This pairing link has expired or was already used. Create a new one on the machine.",
        error,
      );
    }
    return new PairingError(kind, message, error);
  }

  /** Runs the pending pairing with whatever address change was approved. */
  async function run(attempt: Pending): Promise<PairedMachine> {
    const own = { id: attempt.id };
    pending = attempt;
    active = own;
    const prompt: PairingPrompt = {
      ...(state.prompt ?? firstPrompt(attempt, null)),
      id: attempt.id,
    };
    let stage: "identify" | "sign-in" = "identify";
    publish({ step: "connecting", prompt, error: null, notice: null, canCancel: true });

    const approve = ({ environmentId, httpBaseUrl, prior }: FoundMachine) => {
      if (active !== own) throw new PairingError("closed", "The pairing was cancelled.");
      if (typeof environmentId !== "string" || environmentId === "") {
        throw new Error("The address described no machine.");
      }
      if (prior !== null && prior.httpBaseUrl !== httpBaseUrl) {
        const { change } = attempt;
        const approved =
          change?.environmentId === environmentId &&
          change.from === prior.httpBaseUrl &&
          change.to === httpBaseUrl;
        if (!approved) {
          throw new AddressChangeError(
            { environmentId, from: prior.httpBaseUrl, to: httpBaseUrl },
            prior.label,
          );
        }
      }
      stage = "sign-in";
      publish({ ...state, canCancel: false });
    };

    let saved: SavedEnvironmentRecord;
    try {
      // Paired once it is saved. The connect that follows shows in the machine's row, which
      // also says what is wrong and retries.
      saved = await new Promise((resolve, reject) => {
        deps
          .addSavedEnvironment(
            {
              label: attempt.label,
              host: attempt.request.httpBaseUrl,
              pairingCode: attempt.request.credential,
            },
            { approve, onSaved: resolve },
          )
          .then(resolve, reject);
      });
    } catch (error) {
      if (active !== own) throw new PairingError("closed", "The pairing was cancelled.", error);
      active = null;
      if (error instanceof AddressChangeError) {
        pending = { ...attempt, id: deps.newId(), change: error.change };
        ask("confirm-address", addressPrompt(pending, error.change, error.label));
        throw new PairingError(
          "needs-confirmation",
          `${error.label} is saved under another address. Confirm the change first.`,
        );
      }
      const failure = failureOf(error, stage, attempt.request);
      const typed = attempt.source === "typed";
      if (typed) pending = null;
      publish({
        step: "failed",
        prompt: typed ? null : prompt,
        error: failure.message,
        notice: null,
        canCancel: !typed,
      });
      throw failure;
    }
    if (active === own) end();
    return { environmentId: saved.environmentId, label: saved.label };
  }

  return {
    read: (): PairingFlowState => state,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Asks about a link that was opened or scanned. A newer one replaces an unanswered one. */
    review: (link: string, source: Exclude<PairingSource, "typed">): void => {
      if (active !== null) {
        publish({ ...state, notice: BUSY });
        return;
      }
      let request: PairingRequest;
      try {
        request = readPairingLink(link);
      } catch (error) {
        refuse(error as InvalidPairingLinkError);
        return;
      }
      pending = { id: deps.newId(), source, request, label: "", change: null };
      ask(
        "confirm",
        firstPrompt(pending, machineAt(deps.savedMachines(), pending.request.httpBaseUrl)),
      );
    },
    /** Pairs with what the person typed and sent off. */
    pairTyped: async (read: () => PairingRequest, label: string): Promise<PairedMachine> => {
      if (active !== null) throw new PairingError("busy", BUSY);
      let request: PairingRequest;
      try {
        request = read();
      } catch (error) {
        refuse(error as InvalidPairingLinkError);
        throw error;
      }
      const attempt = {
        id: deps.newId(),
        source: "typed",
        request,
        label,
        change: null,
      } satisfies Pending;
      if (request.namesAnother) {
        pending = attempt;
        ask("confirm", firstPrompt(attempt, machineAt(deps.savedMachines(), request.httpBaseUrl)));
        throw new PairingError(
          "needs-confirmation",
          `This link leads to ${request.host}. Confirm it first.`,
        );
      }
      publish(IDLE);
      return run(attempt);
    },
    /** The person's yes to the prompt named, or their second try after it failed. */
    confirm: (id: string): Promise<PairedMachine> => {
      if (active !== null) return Promise.reject(new PairingError("busy", BUSY));
      if (pending === null || pending.id !== id) {
        return Promise.reject(new PairingError("closed", "This pairing is no longer open."));
      }
      // Another id from here on: a second tap on this prompt cannot answer the next one.
      return run({ ...pending, id: deps.newId() });
    },
    /** Lets go of the request named; a pairing the machine already granted still lands. */
    cancel: (id: string): void => {
      if (pending?.id === id && state.canCancel) end();
    },
    cancelActive: (): void => {
      if (active !== null && state.canCancel) end();
    },
    /** Takes a failure or a notice off the screen. */
    dismiss: (): void => {
      if (active === null && pending === null) end();
    },
  };
}

export type PairingFlow = ReturnType<typeof createPairingFlow>;
