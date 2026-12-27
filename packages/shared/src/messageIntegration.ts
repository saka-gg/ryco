/**
 * Messages a chat receives from an integration, and what one does to a chat without a message: an
 * assistant outside Ryco, connected on the Hub or paired with the node as an MCP client. The node
 * mints these messages' ids (and refuses them from clients), so an id names its integration, and
 * clients read it back to show who wrote it. Apart from `interThreadMessage.ts` because the server
 * needs it only once an integration writes.
 *
 * @module messageIntegration
 */
import type { HubAppBrand } from "@ryco/contracts/hub-app-primitives";
import {
  AGENT_CONTROL_MESSAGE_ID_PREFIX,
  INTEGRATION_ACTION_ACTIVITY_KIND,
} from "@ryco/contracts/orchestration";

/**
 * An assistant outside Ryco that acts through its MCP servers, as it was called when it acted: a
 * later rename or removal does not rewrite the chat.
 */
export interface MessageIntegration {
  /** `app`: connected on the Hub. `mcp`: paired with this node. */
  readonly via: "app" | "mcp";
  readonly name: string;
  readonly brand: HubAppBrand | null;
}

const INTEGRATION_BRANDS: Readonly<Record<HubAppBrand, true>> = {
  claude: true,
  chatgpt: true,
  cursor: true,
  vscode: true,
};
const isIntegrationBrand = (value: string): value is HubAppBrand =>
  Object.hasOwn(INTEGRATION_BRANDS, value);

/** Half of a character pair, from a name cut in the middle: `encodeURIComponent` refuses it. */
const LONE_SURROGATE = /\p{Surrogate}/gu;

/** `-app:<brand>:<name>` or `-mcp::<name>`. The encoded name holds no colon either. */
const integrationMarker = ({ via, brand, name }: MessageIntegration): string =>
  `-${via}:${brand ?? ""}:${encodeURIComponent(name.replace(LONE_SURROGATE, "\uFFFD"))}`;
const INTEGRATION_MESSAGE_ID = /^[^:]*-(app|mcp):([a-z]*):([^:]*)-(send-message|create-\d+)$/u;

/**
 * The id of a message an integration sent (`send-message`), or of the first message of the
 * `<index>`th chat it started (`create-<index>`):
 * `message-agent-control-<operation>-app:<brand>:<name>-<step>`. Clients that predate it fold a
 * sent message as another agent's, by its suffix.
 */
export function integrationMessageId(input: {
  readonly operationSlug: string;
  readonly integration: MessageIntegration;
  readonly step: "send-message" | `create-${number}`;
}): string {
  return `${AGENT_CONTROL_MESSAGE_ID_PREFIX}${input.operationSlug}${integrationMarker(input.integration)}-${input.step}`;
}

/**
 * The integration behind a message and what it did with it; null for any other message, and for
 * one from before ids named it.
 */
export function messageIntegrationOf(
  id: string,
): (MessageIntegration & { readonly action: "sent" | "started" }) | null {
  if (!id.startsWith(AGENT_CONTROL_MESSAGE_ID_PREFIX)) return null;
  const match = INTEGRATION_MESSAGE_ID.exec(id);
  if (match === null) return null;
  const [, via, brand, encodedName, step] = match;
  try {
    const name = decodeURIComponent(encodedName!).trim();
    if (name.length === 0) return null;
    return {
      via: via as MessageIntegration["via"],
      name,
      brand: isIntegrationBrand(brand!) ? brand : null,
      action: step === "send-message" ? "sent" : "started",
    };
  } catch {
    return null;
  }
}

/** The integration behind an `integration.action` activity; null for any other, or a cut payload. */
export function activityIntegrationOf(activity: {
  readonly kind: string;
  readonly payload: unknown;
}): MessageIntegration | null {
  if (activity.kind !== INTEGRATION_ACTION_ACTIVITY_KIND) return null;
  const { via, name, brand } = (activity.payload ?? {}) as Readonly<Record<string, unknown>>;
  if (typeof name !== "string" || name.trim().length === 0) return null;
  return {
    via: via === "app" ? "app" : "mcp",
    name,
    brand: typeof brand === "string" && isIntegrationBrand(brand) ? brand : null,
  };
}
