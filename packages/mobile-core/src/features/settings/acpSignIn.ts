import { i18n } from "@ryco/client-runtime/i18n";
import { settingsProvidersMessages } from "@ryco/client-runtime/i18n/messages/settingsProviders";
import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import type { AcpAgentConfig } from "@ryco/client-runtime/state/settings/acpAgentConfig";
import type { AcpRegistryAuthMethod, ProviderInstanceId } from "@ryco/contracts";

import { createCell } from "../../bridge/source.ts";
import { machineText, type MachineSettings } from "./machineSettings.ts";
import { acpAuthMethodRow } from "./model/providerInstancesModel.ts";
import { buttonRow, plainRow, type PageSection } from "./page.ts";

interface SignInState {
  readonly methods: ReadonlyArray<AcpRegistryAuthMethod>;
  readonly isBusy: boolean;
  readonly message: string | null;
}

const NOTHING_YET: SignInState = { methods: [], isBusy: false, message: null };

/**
 * Signs an ACP agent in on its machine: checking starts the agent there to list its ways to sign
 * in. One the agent runs itself starts from here and finishes on the machine, in the agent's own
 * flow; the others say what to set up. This phone never sees a password, a code or a token.
 */
export function createAcpSignIn(input: {
  readonly machine: Pick<MachineSettings, "read">;
  readonly instanceId: ProviderInstanceId;
  readonly client: () => WsRpcClient | null;
}) {
  const { machine, instanceId } = input;
  const state = createCell(NOTHING_YET);
  /** What was asked about: another agent or command starts over. */
  let subject = "";
  let attempt = 0;

  const ask = async (
    config: string,
    failed: "acp.auth.checkFailed" | "acp.auth.signInFailed",
    run: (server: WsRpcClient["server"]) => Promise<Partial<SignInState>>,
  ) => {
    const server = input.client()?.server;
    if (server === undefined || !machine.read().editable) {
      throw new Error(machineText()("acp.auth.connect"));
    }
    if (subject === config && state.read().isBusy) return;
    const own = ++attempt;
    const known = subject === config ? state.read().methods : [];
    subject = config;
    state.write({ methods: known, isBusy: true, message: null });
    let answer: Partial<SignInState>;
    try {
      answer = await run(server);
    } catch (cause) {
      answer = {
        message: cause instanceof Error && cause.message ? cause.message : machineText()(failed),
      };
    }
    if (own === attempt) state.write({ ...state.read(), isBusy: false, ...answer });
  };

  return {
    subscribe: state.subscribe,
    close: () => {
      attempt += 1;
      subject = "";
      state.write(NOTHING_YET);
    },
    section: ({ source }: AcpAgentConfig, config: unknown): PageSection => {
      const t = machineText();
      const words = i18n.translator(i18n.getSnapshot(), settingsProvidersMessages);
      const { editable, connected, readOnlyReason } = machine.read();
      const asked = JSON.stringify(config ?? null);
      const { methods, isBusy, message } = subject === asked ? state.read() : NOTHING_YET;
      const isEnabled = editable && !isBusy;
      return {
        id: "sign-in",
        title: t("acp.auth.title"),
        footer: message,
        rows: [
          buttonRow({
            id: "check-sign-in",
            symbol: "person.badge.key",
            label: isBusy ? words("acpAuth.working") : t("acp.auth.check"),
            detail: !connected
              ? t("acp.auth.connect")
              : !editable
                ? readOnlyReason
                : source === "local"
                  ? t("acp.auth.checkLocal")
                  : t("acp.auth.checkRegistry"),
            isEnabled,
            act: () =>
              ask(asked, "acp.auth.checkFailed", async (server) => {
                const found = await server.getAcpRegistryAuthMethods({ instanceId });
                return {
                  methods: found,
                  message: found.length === 0 ? machineText()("acp.auth.noMethods") : null,
                };
              }),
          }),
          ...methods.map((method) => {
            const row = acpAuthMethodRow(method, t);
            const base = { id: `sign-in.${row.id}`, label: row.label, detail: row.detail };
            return row.runnable
              ? buttonRow({
                  ...base,
                  symbol: "arrow.right.circle",
                  value: words("acpAuth.signIn"),
                  isEnabled,
                  act: () =>
                    ask(asked, "acp.auth.signInFailed", async (server) => {
                      const { authenticated } = await server.authenticateAcpRegistry({
                        instanceId,
                        methodId: row.id,
                      });
                      return {
                        message: machineText()(
                          authenticated ? "acp.auth.signedIn" : "acp.auth.notFinished",
                        ),
                      };
                    }),
                })
              : plainRow({ ...base, symbol: "info.circle" });
          }),
        ],
      };
    },
  };
}
