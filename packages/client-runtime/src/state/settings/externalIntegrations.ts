import type {
  AgentControlExternalIntegration,
  AgentControlExternalIntegrationDetail,
  AgentControlExternalIntegrationListResult,
  AgentControlExternalCreateResult,
  AgentControlExternalTopology,
  AgentControlIntegrationId,
} from "@ryco/contracts";

/** Transport-independent settings state. Its shape has no credential field by design. */
export interface ExternalIntegrationSettingsState {
  readonly integrations: ReadonlyArray<AgentControlExternalIntegrationDetail>;
  readonly topology: AgentControlExternalTopology;
  readonly pairingCodes: Readonly<Record<string, string>>;
}

export const emptyExternalIntegrationSettingsState = (): ExternalIntegrationSettingsState => ({
  integrations: [],
  topology: { available: false, reason: "Not loaded." },
  pairingCodes: {},
});

/**
 * Whether the node keeps this integration for a connected app (`docs/hub-apps.md`). It has no
 * credential, pairing or grants to manage here, so it belongs to the Connected apps section and
 * never among the standalone integrations.
 */
export const isAgentControlHubApp = (integration: AgentControlExternalIntegration): boolean =>
  integration.hubConnectionId !== undefined;

export const applyExternalIntegrationList = (
  _state: ExternalIntegrationSettingsState,
  result: AgentControlExternalIntegrationListResult,
): ExternalIntegrationSettingsState => ({
  integrations: result.integrations.filter((detail) => !isAgentControlHubApp(detail.integration)),
  topology: result.topology,
  // Pairing codes are ceremony-only and do not survive a refresh/reconnect.
  pairingCodes: {},
});

export const applyExternalIntegrationPairing = (
  state: ExternalIntegrationSettingsState,
  result: AgentControlExternalCreateResult,
): ExternalIntegrationSettingsState => ({
  ...state,
  integrations: [
    ...state.integrations.filter(
      (detail) => detail.integration.integrationId !== result.detail.integration.integrationId,
    ),
    result.detail,
  ],
  pairingCodes: {
    ...state.pairingCodes,
    ...(result.pairingCode === null
      ? {}
      : { [result.detail.integration.integrationId]: result.pairingCode }),
  },
});

export const removeExternalIntegration = (
  state: ExternalIntegrationSettingsState,
  integrationId: AgentControlIntegrationId,
): ExternalIntegrationSettingsState => {
  const pairingCodes = { ...state.pairingCodes };
  delete pairingCodes[integrationId];
  return {
    ...state,
    integrations: state.integrations.filter(
      (detail) => detail.integration.integrationId !== integrationId,
    ),
    pairingCodes,
  };
};
