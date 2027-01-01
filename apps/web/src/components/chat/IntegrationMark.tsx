import type { MessageIntegration } from "@ryco/client-runtime/state/threads/interThreadMessage";
import { INTER_THREAD_COPY } from "@ryco/client-runtime/state/threads/interThreadMessage";
import { PlugIcon } from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { HubAppMark } from "../hostedHub/apps/HubAppIcon";
import {
  TIMELINE_MARK_CLASS_NAME,
  TIMELINE_MARK_STRONG_CLASS_NAME,
  TimelineMarkIcon,
} from "./TimelineMark";

/** An integration's logo when the Hub recognized it, a plug for any other. Never from its name. */
export function IntegrationMark(props: {
  readonly integration: Pick<MessageIntegration, "brand">;
  readonly className?: string;
}) {
  const { brand } = props.integration;
  return brand === null ? (
    <PlugIcon aria-hidden className={props.className} />
  ) : (
    <HubAppMark brand={brand} className={cn(props.className)} />
  );
}

/** Above a chat's first message, when a connected app or MCP client started the chat. */
export function StartedByIntegration(props: { readonly integration: MessageIntegration }) {
  const { integration } = props;
  return (
    <p
      className="flex min-w-0 max-w-full items-center gap-1.5 text-xs leading-[18px] text-muted-foreground"
      data-started-by-integration={integration.via}
      title={INTER_THREAD_COPY.integration[integration.via]}
    >
      <span className="shrink-0">{INTER_THREAD_COPY.startedBy}</span>
      <IntegrationMark integration={integration} className="size-3.5 shrink-0 text-foreground" />
      <span className="min-w-0 truncate font-semibold text-foreground">{integration.name}</span>
    </p>
  );
}

/** The line for what an integration did to the chat without a message: "ChatGPT stopped…". */
export const IntegrationActionRow = memo(function IntegrationActionRow(props: {
  readonly integration: MessageIntegration;
  /** The whole sentence, which starts with the integration's name. */
  readonly label: string;
  readonly createdAt: string;
}) {
  const { integration, label } = props;
  const did = label.startsWith(integration.name) ? label.slice(integration.name.length) : null;
  return (
    <div
      role="note"
      aria-label={label}
      title={`${label} · ${new Date(props.createdAt).toLocaleString()}`}
      className={TIMELINE_MARK_CLASS_NAME}
      data-integration-action
    >
      <TimelineMarkIcon>
        <IntegrationMark integration={integration} className="text-foreground" />
      </TimelineMarkIcon>
      <span className="min-w-0 truncate" aria-hidden>
        {did === null ? null : (
          <span className={TIMELINE_MARK_STRONG_CLASS_NAME}>{integration.name}</span>
        )}
        {did ?? label}
      </span>
    </div>
  );
});
