import { EnvironmentId } from "@ryco/contracts";
import type { HubAppConnectionId, HubAppNode, HubAppsOverview } from "@ryco/contracts/hub-apps";
import { ArrowLeftIcon, BlocksIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useCallback, useState } from "react";

import { refreshHubApps, useHubApps } from "../../../hostedHub/hubApps";
import { openHostedHome } from "../../../hostedHub/nodeRouteOrchestrator";
import { usePresentationTier } from "../../../hooks/usePresentationTier";
import { DeviceIcon } from "../../DeviceIcon";
import { Alert, AlertAction, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../ui/empty";
import { Skeleton } from "../../ui/skeleton";
import { HubNavLinks, HubUserMenu } from "../shell/HubNav";
import { HubPage } from "../shell/HubPage";
import { HubShell } from "../shell/HubShell";
import { HubAppDeviceSwitch } from "./HubAppDeviceStatus";
import { HubAppConnectionList } from "./HubAppConnectionList";
import { HubAppSetupPanel } from "./HubAppSetupPanel";
import { HubAppSheet } from "./HubAppSheet";
import { HubAppTokenDialog } from "./HubAppTokenDialog";

/** An app finishes its sign-in in another tab; the page notices within seconds. */
const APPS_PAGE_POLL_MS = 10_000;

/**
 * The Hub's Apps page: how to connect an assistant, the ones connected, and
 * where they can work (`docs/hub-apps.md`).
 */
export function HubAppsPage() {
  const { status, overview } = useHubApps(APPS_PAGE_POLL_MS);
  // The page works on a phone because an app's sign-in opens there, but the
  // frozen phone tier has no Hub bar: this is its way back.
  const isPhoneTier = usePresentationTier() === "phone";

  return (
    <HubShell nav={<HubNavLinks current="apps" />} trailing={<HubUserMenu />}>
      {isPhoneTier ? (
        <Button variant="ghost" className="-ml-3 mb-4 min-h-11 self-start" onClick={openHostedHome}>
          <ArrowLeftIcon aria-hidden /> Home
        </Button>
      ) : null}
      <HubPage
        title="Apps"
        description="Use Ryco from Claude, ChatGPT and other assistants. You decide what each one may do, and where."
      >
        {overview ? (
          <>
            {status === "error" ? <StaleOverviewNotice /> : null}
            <AppsOverview overview={overview} />
          </>
        ) : status === "unsupported" ? (
          <UnsupportedHub />
        ) : status === "error" ? (
          <LoadFailure />
        ) : (
          <LoadingOverview />
        )}
      </HubPage>
    </HubShell>
  );
}

const PAGE_GRID_CLASS_NAME = "grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_18.5rem]";

function AppsOverview({ overview }: { readonly overview: HubAppsOverview }) {
  const { connections, nodes, mcpUrl } = overview;
  // The id, not the connection: the list is read again while the sheet is open.
  const [openId, setOpenId] = useState<HubAppConnectionId | null>(null);
  const [creatingToken, setCreatingToken] = useState(false);
  // A new key per opening, so a second token starts from an empty form.
  const [tokenAttempt, setTokenAttempt] = useState(0);
  const opened = connections.find((entry) => entry.connectionId === openId) ?? null;
  const createToken = useCallback(() => {
    setTokenAttempt((attempt) => attempt + 1);
    setCreatingToken(true);
  }, []);

  return (
    <div className={PAGE_GRID_CLASS_NAME}>
      <div className="min-w-0 space-y-8">
        {connections.length > 0 ? (
          <section>
            <h2 className="mb-3 font-medium text-base">
              Connected{" "}
              <span className="font-normal text-muted-foreground tabular-nums">
                {connections.length}
              </span>
            </h2>
            <HubAppConnectionList
              connections={connections}
              nodes={nodes}
              onOpen={(connection) => setOpenId(connection.connectionId)}
            />
          </section>
        ) : null}
        <HubAppSetupPanel mcpUrl={mcpUrl} onCreateToken={createToken} />
      </div>
      <AppDevices nodes={nodes} />
      {opened ? (
        <HubAppSheet
          key={opened.connectionId}
          connection={opened}
          nodes={nodes}
          open
          onOpenChange={(open) => {
            if (!open) setOpenId(null);
          }}
        />
      ) : null}
      {tokenAttempt > 0 ? (
        <HubAppTokenDialog
          key={tokenAttempt}
          mcpUrl={mcpUrl}
          nodes={nodes}
          open={creatingToken}
          onOpenChange={setCreatingToken}
        />
      ) : null}
    </div>
  );
}

/** Where apps can work: every device with its own switch, off until its owner turns it on. */
function AppDevices({ nodes }: { readonly nodes: ReadonlyArray<HubAppNode> }) {
  return (
    <section>
      <h2 className="mb-3 font-medium text-base">Devices</h2>
      {nodes.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No devices yet. Add one, then turn connected apps on for it.
        </p>
      ) : (
        <ul
          role="list"
          className="divide-y divide-border/60 rounded-2xl border border-border/70 bg-background/40"
        >
          {nodes.map((node) => (
            <li key={node.nodeId} className="px-4 py-3">
              <p className="flex min-w-0 items-center gap-2.5">
                <DeviceIcon
                  environmentId={EnvironmentId.make(node.environmentId)}
                  label={node.label}
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="truncate font-medium text-sm">{node.label}</span>
              </p>
              <HubAppDeviceSwitch node={node} className="mt-1.5 justify-between pl-6.5" />
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-muted-foreground text-xs leading-relaxed">
        Apps reach a device only after its owner turned them on there.
      </p>
    </section>
  );
}

function LoadingOverview() {
  return (
    <div className={PAGE_GRID_CLASS_NAME}>
      <p role="status" className="sr-only">
        Loading your apps…
      </p>
      <Skeleton className="h-96 w-full rounded-2xl" />
      <Skeleton className="h-40 w-full rounded-2xl" />
    </div>
  );
}

function StaleOverviewNotice() {
  return (
    <Alert variant="warning" role="status" className="mb-6">
      <TriangleAlertIcon aria-hidden />
      <AlertDescription>This may be out of date. The Hub did not answer just now.</AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={() => void refreshHubApps()}>
          Try again
        </Button>
      </AlertAction>
    </Alert>
  );
}

function LoadFailure() {
  return (
    <Empty className="min-h-64">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <TriangleAlertIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>Your apps could not be loaded</EmptyTitle>
        <EmptyDescription role="alert">The Hub did not answer. Nothing changed.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={() => void refreshHubApps()}>
          <RefreshCwIcon aria-hidden /> Try again
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function UnsupportedHub() {
  return (
    <Empty className="min-h-64">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <BlocksIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>This Hub doesn't support connected apps</EmptyTitle>
        <EmptyDescription>
          Whoever runs it can add them with an update. Your devices and threads work as before.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
