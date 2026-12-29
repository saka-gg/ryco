/**
 * The ids of messages integrations write (`@ryco/shared/messageIntegration`). Loaded with the first
 * one, off the boot path.
 *
 * @module agentControl/integrationMessages
 */
import { MessageId, type AgentControlExternalIntegrationPrincipal } from "@ryco/contracts";
import { integrationMessageId, type MessageIntegration } from "@ryco/shared/messageIntegration";

export const messageIdFrom = (
  principal: AgentControlExternalIntegrationPrincipal,
  operationSlug: string,
  step: "send-message" | `create-${number}`,
): MessageId => {
  const integration: MessageIntegration = {
    via: principal.hubConnectionId === undefined ? "mcp" : "app",
    name: principal.label ?? "An integration",
    brand: principal.hubAppBrand ?? null,
  };
  return MessageId.make(integrationMessageId({ operationSlug, integration, step }));
};
