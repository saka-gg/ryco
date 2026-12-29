import {
  getHostedHubApi,
  hostedHubController,
  hostedHubStore,
} from "@ryco/client-runtime/authorization";
import { EnvironmentId } from "@ryco/contracts/base-schemas";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { acquireMobileHostedNode } from "../../hostedHub/acquireNode.ts";
import { mobileLinkedDirectAccessStore } from "../../hostedHub/linkedDirectAccessState.ts";
import type { PhoneCore } from "../../runtime.ts";
import { ICON_CHOICES, saveMachineIcon } from "../connection/machines.ts";
import type { MachineActionId } from "../connection/model/machinesSheetModel.ts";
import { hubContract, type AccountPageState } from "./contract.ts";
import { hubMachinesSource, readHubMachine, type HubMachineReference } from "./hubMachines.ts";
import { ACCOUNT_WORDS, createHubSession } from "./hubSession.ts";
import { lazyModule } from "./lazy.ts";
import { resolveExactNodeRoute } from "./model/exactNodeRouteModel.ts";
import { revokeMachine } from "./machineRevoke.ts";
import { machineSecuritySource, runSecurityDecision } from "./machineSecurity.ts";
import { CeremonyError, createCeremonies } from "./machineVerification.ts";

const signInFailure = failureOf(hubContract.commands.signIn);
const actionFailure = failureOf(hubContract.commands.runMachineAction);
const prepareFailure = failureOf(hubContract.commands.prepareSecurity);
const renameFailure = failureOf(hubContract.commands.renameMachine);
const revokeFailure = failureOf(hubContract.commands.revokeMachine);
const iconFailure = failureOf(hubContract.commands.setMachineIcon);
const securityFailure = failureOf(hubContract.commands.runSecurityAction);
const ceremonyFailure = failureOf(hubContract.commands.confirmVerification);

const openPromptFailure = failureOf(hubContract.commands.openAccountPrompt);
const submitFailure = failureOf(hubContract.commands.submitAccountPrompt);
const removeFailure = failureOf(hubContract.commands.removeAccountItem);
const renameItemFailure = failureOf(hubContract.commands.renameAccountItem);

/** The account's page and every decision on it: no part of a launch. */
const accountPage = lazyModule(() => import("./account.ts"));
const ACCOUNT_LOADING: AccountPageState = {
  loading: true,
  sections: [],
  deleteAccount: null,
  error: null,
  messages: [],
  retryLabel: null,
  recoveryCodes: null,
  prompt: null,
  words: ACCOUNT_WORDS,
};

function subscribeAccount(listener: () => void): () => void {
  let stop: (() => void) | null = null;
  const attach = () => {
    stop ??= accountPage.read()?.subscribeAccountPage(listener) ?? null;
  };
  attach();
  const stopLoading = accountPage.subscribe(() => {
    attach();
    listener();
  });
  return () => {
    stopLoading();
    stop?.();
  };
}

/** Runs a step of the account's page, with its refusal as the command's own. */
async function accountStep(
  run: (page: Awaited<ReturnType<typeof accountPage.ready>>) => void | Promise<void>,
  fail: (code: "not-offered" | "failed", message: string, cause: unknown) => Error,
): Promise<Record<never, never>> {
  const page = await accountPage.ready();
  try {
    await run(page);
    return {};
  } catch (error) {
    if (error instanceof page.NotOffered) throw fail("not-offered", error.message, error);
    throw fail("failed", error instanceof Error ? error.message : String(error), error);
  }
}

const NOT_OFFERED = "This machine does not offer that right now.";

/** Ends a sign-in under way. One that already succeeded stays signed in. */
function cancelSignIn(): void {
  if (hostedHubStore.getState().accountStatus === "authenticating") {
    hostedHubController.cancelAuthentication();
  }
}

/** The ceremony's step, with its failure as the command's own. */
async function ceremonyStep(run: () => void | Promise<void>): Promise<Record<never, never>> {
  try {
    await run();
    return {};
  } catch (error) {
    if (error instanceof CeremonyError) throw ceremonyFailure(error.code, error.message, error);
    throw error;
  }
}

/** Runs an action that has no screen of its own. Resolves what went wrong, or null. */
async function runAction(
  { nodeId, environmentId }: HubMachineReference,
  label: string,
  action: MachineActionId,
): Promise<string | null> {
  const id = EnvironmentId.make(environmentId);
  switch (action) {
    case "use":
    case "verify":
      await acquireMobileHostedNode(nodeId);
      return null;
    case "add-direct": {
      const { addMobileDirectAccess } =
        await import("../../hostedHub/linkedDirectAccessRuntime.ts");
      await addMobileDirectAccess({ environmentId: id, label });
      return mobileLinkedDirectAccessStore.getState().notice[id] ?? null;
    }
    case "remove-direct": {
      const { removeMobileDirectAccess } =
        await import("../../hostedHub/linkedDirectAccessRuntime.ts");
      await removeMobileDirectAccess(id);
      return null;
    }
    default:
      // The others open a screen.
      throw actionFailure("not-allowed", NOT_OFFERED);
  }
}

export function hubFeature(core: PhoneCore): Feature {
  const session = createHubSession();
  const ceremonies = createCeremonies();

  return implementFeature(hubContract, {
    topics: {
      session: () => ({
        read: () => ({ state: session.read(), lists: {} }),
        subscribe: session.subscribe,
      }),
      account: () => ({
        read: () => ({
          state: accountPage.read()?.readAccountPage() ?? ACCOUNT_LOADING,
          lists: {},
        }),
        subscribe: subscribeAccount,
      }),
      machines: () => {
        const source = hubMachinesSource(core);
        return {
          read: () => {
            const { state, rows } = source.machines();
            return { state, lists: { rows } };
          },
          subscribe: source.subscribe,
        };
      },
      machine: (reference) => {
        const source = hubMachinesSource(core);
        return {
          read: () => ({
            state: { ...source.machine(reference), iconChoices: ICON_CHOICES },
            lists: {},
          }),
          subscribe: source.subscribe,
        };
      },
      security: machineSecuritySource,
      verification: (reference) => {
        const ceremony = ceremonies.source(reference);
        return {
          read: () => ({ state: ceremony.read(), lists: {} }),
          subscribe: ceremony.subscribe,
        };
      },
    },
    commands: {
      signIn: async ({ method }, { signal }) => {
        const { accountStatus } = hostedHubStore.getState();
        if (accountStatus === "authenticating" || accountStatus === "signing-out") {
          throw signInFailure("busy", "Another sign-in is under way.");
        }
        if (!(await session.prepare())) {
          throw signInFailure("unavailable", "This device cannot sign in to a Hub.");
        }
        if (signal.aborted) throw signInFailure("closed", "The sign-in was cancelled.");
        // The saved sign-in may have come back while the key was loading.
        if (hostedHubStore.getState().accountStatus !== "authenticated") {
          signal.addEventListener("abort", cancelSignIn);
          try {
            await (method === "github"
              ? hostedHubController.signInWithExternalProvider("github")
              : hostedHubController.signIn());
          } finally {
            signal.removeEventListener("abort", cancelSignIn);
          }
        }
        const state = hostedHubStore.getState();
        if (state.accountStatus === "authenticated" && state.account !== null) {
          return { displayName: state.account.displayName };
        }
        if (state.errorMessage === null) {
          throw signInFailure("closed", "The sign-in was cancelled.");
        }
        throw signInFailure(state.errorReason ?? "failed", state.errorMessage);
      },
      cancelSignIn: () => {
        cancelSignIn();
        return {};
      },
      signOut: async () => {
        const { accountStatus } = hostedHubStore.getState();
        if (accountStatus === "authenticated") await hostedHubController.signOut();
        return {};
      },
      retrySession: async () => {
        await session.retry();
        return {};
      },
      refreshAccount: async () => {
        await (await accountPage.ready()).refreshAccountPage();
        return {};
      },
      openAccountPrompt: ({ row }) =>
        accountStep(
          (page) => page.openAccountPrompt(row),
          (_code, message, cause) => openPromptFailure("not-offered", message, cause),
        ),
      editAccountPrompt: async ({ prompt, texts }) => {
        (await accountPage.ready()).editAccountPrompt(prompt, texts);
        return {};
      },
      submitAccountPrompt: ({ prompt, texts }) =>
        accountStep(
          (page) => page.submitAccountPrompt(prompt, texts),
          (_code, message, cause) => submitFailure("not-offered", message, cause),
        ),
      dismissAccountPrompt: async ({ prompt }) => {
        (await accountPage.ready()).dismissAccountPrompt(prompt);
        return {};
      },
      removeAccountItem: ({ item }) =>
        accountStep((page) => page.removeAccountItem(item), removeFailure),
      renameAccountItem: ({ item, label }) =>
        accountStep((page) => page.renameAccountItem(item, label), renameItemFailure),
      dismissRecoveryCodes: async () => {
        (await accountPage.ready()).dismissRecoveryCodes();
        return {};
      },
      acknowledgeDelivery: ({ environmentId }) => {
        hostedHubController.acknowledgeDeliveryUnknown(EnvironmentId.make(environmentId));
        return {};
      },
      refreshMachines: async () => {
        if (hostedHubStore.getState().accountStatus === "authenticated") {
          await hostedHubController.refreshDirectory();
          await core.hub.recovery.retry();
        }
        return {};
      },
      runMachineAction: async ({ action, ...reference }) => {
        const machine = await readHubMachine(reference);
        const offered =
          machine?.page.actions.some((entry) => entry.id === action && entry.enabled) === true ||
          machine?.page.connection.some((entry) => entry.action === action && entry.enabled) ===
            true;
        if (machine === null || !offered) throw actionFailure("not-allowed", NOT_OFFERED);
        const problem = await runAction(reference, machine.row.label, action);
        if (problem !== null) throw actionFailure("failed", problem);
        return {};
      },
      prepareSecurity: async (reference) => {
        const target = resolveExactNodeRoute(reference, hostedHubStore.getState().nodes);
        if (target === null) {
          throw prepareFailure("not-allowed", "Your Hub does not list this machine.");
        }
        await acquireMobileHostedNode(target.nodeId);
        return {};
      },
      leaveMachine: async () => {
        await hostedHubController.returnToDirectory();
        return {};
      },
      retryMachine: async () => {
        await hostedHubController.retrySelectedNode();
        return {};
      },
      renameMachine: async ({ label, ...reference }) => {
        if ((await readHubMachine(reference))?.page.renameEnabled !== true) {
          throw renameFailure("not-allowed", "Only the node's owner can rename it.");
        }
        if (label.trim() === "") {
          throw renameFailure("not-allowed", "Enter a name for this machine.");
        }
        try {
          await getHostedHubApi().renameNode(reference.nodeId, label);
        } catch (error) {
          throw renameFailure(
            "failed",
            error instanceof Error ? error.message : "The name could not be saved. Try again.",
            error,
          );
        }
        await hostedHubController.refreshDirectory();
        return {};
      },
      revokeMachine: async (reference) => {
        const outcome = await revokeMachine(reference);
        if ("notice" in outcome) return outcome;
        throw revokeFailure(outcome.code, outcome.message);
      },
      setMachineIcon: async ({ kind, ...reference }) => {
        const editable = (await readHubMachine(reference))?.page.iconEditable === true;
        const saved =
          editable &&
          (await saveMachineIcon(core, EnvironmentId.make(reference.environmentId), kind).catch(
            (error: unknown) => {
              throw iconFailure(
                "failed",
                "Could not save the icon. Reconnect to the machine and try again.",
                error,
              );
            },
          ));
        if (!saved) {
          throw iconFailure("not-allowed", "Connect as the device owner to change its icon.");
        }
        return {};
      },
      runSecurityAction: async ({ action, ...reference }) => {
        const outcome = await runSecurityDecision(reference, action);
        if (outcome === "not-offered") throw securityFailure("not-offered", NOT_OFFERED);
        if (outcome === "failed") {
          throw securityFailure("failed", "This phone could not save that. Nothing was changed.");
        }
        return {};
      },
      chooseVerificationPath: ({ path, ...reference }) =>
        ceremonyStep(() => ceremonies.require(reference).choosePath(path)),
      requestApproval: (reference) =>
        ceremonyStep(() => ceremonies.require(reference).requestApproval()),
      cancelApprovalRequest: (reference) =>
        ceremonyStep(() => ceremonies.require(reference).cancelRequest()),
      approveWithCode: ({ code, ...reference }) =>
        ceremonyStep(() => ceremonies.require(reference).approveWithCode(code)),
      enterFingerprint: ({ fingerprint, ...reference }) =>
        ceremonyStep(() => ceremonies.require(reference).enterFingerprint(fingerprint)),
      acknowledgeComparison: ({ safetyNumber, acknowledged, ...reference }) =>
        ceremonyStep(() => ceremonies.require(reference).acknowledge(safetyNumber, acknowledged)),
      confirmVerification: (reference) =>
        ceremonyStep(() => ceremonies.require(reference).confirm()),
      dismissVerification: (reference) => {
        ceremonies.find(reference)?.dismiss();
        return {};
      },
    },
  });
}
