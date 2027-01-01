import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { EnvironmentId } from "@ryco/contracts";
import type { HubAppConnectionId, HubAppNode, HubAppsOverview } from "@ryco/contracts/hub-apps";
import { BlocksIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { refreshHubApps, useHubApps } from "../../../hostedHub/hubApps";
import { useTranslation } from "../../../i18n";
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
import { HubChangingText, HubEntrance, useHubEntrance } from "../shell/HubMotion";
import { HUB_SURFACE_CLASS_NAME, HubSectionHeading } from "../shell/HubSection";
import { keepsAccountLabels } from "./hubAppAccount.logic";
import { HubAppDeviceSwitch } from "./HubAppDeviceStatus";
import { HubAppConnectionList } from "./HubAppConnectionList";
import { HubAppSetupPanel } from "./HubAppSetupPanel";
import { HubAppSheet } from "./HubAppSheet";
import { HubAppTokenDialog } from "./HubAppTokenDialog";

/** An app finishes its sign-in in another tab; the page notices within seconds. */
const APPS_PAGE_POLL_MS = 10_000;

/**
 * The apps themselves, without a page around them: the website shows the
 * devices beside them, the desktop app's settings below, with their limits.
 */
export function HubApps({
  renderDevices,
}: {
  readonly renderDevices?: (nodes: ReadonlyArray<HubAppNode>) => ReactNode;
}) {
  const { status, overview } = useHubApps(APPS_PAGE_POLL_MS);
  if (overview) {
    return (
      <>
        {status === "error" ? <StaleOverviewNotice /> : null}
        <AppsOverview overview={overview} renderDevices={renderDevices} />
      </>
    );
  }
  if (status === "unsupported") return <UnsupportedHub />;
  return status === "error" ? <LoadFailure /> : <LoadingOverview />;
}

const PAGE_GRID_CLASS_NAME = "grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_18.5rem]";

interface OpenApp {
  /** The id, not the connection: the list is read again while the sheet is open. */
  readonly connectionId: HubAppConnectionId;
  /** Where its row was on screen, for the sheet to open from. */
  readonly fromTop: number | null;
}

function AppsOverview({
  overview,
  renderDevices,
}: {
  readonly overview: HubAppsOverview;
  readonly renderDevices: ((nodes: ReadonlyArray<HubAppNode>) => ReactNode) | undefined;
}) {
  const t = useTranslation(hubAppsMessages);
  const { connections, nodes, mcpUrl } = overview;
  const entering = useHubEntrance("apps");
  const [openApp, setOpenApp] = useState<OpenApp | null>(null);
  const [creatingToken, setCreatingToken] = useState(false);
  // A new key per opening, so a second token starts from an empty form.
  const [tokenAttempt, setTokenAttempt] = useState(0);
  const opened = connections.find((entry) => entry.connectionId === openApp?.connectionId) ?? null;
  const createToken = useCallback(() => {
    setTokenAttempt((attempt) => attempt + 1);
    setCreatingToken(true);
  }, []);

  return (
    <div className={renderDevices ? "space-y-9" : PAGE_GRID_CLASS_NAME}>
      <div className="min-w-0 space-y-8">
        {connections.length > 0 ? (
          <HubEntrance index={0} active={entering}>
            <section>
              <HubSectionHeading
                title={
                  <>
                    {t("page.connected")}
                    <HubChangingText
                      text={String(connections.length)}
                      className="font-normal text-muted-foreground"
                    />
                  </>
                }
              />
              <HubAppConnectionList
                connections={connections}
                nodes={nodes}
                openId={opened?.connectionId ?? null}
                onOpen={({ connectionId }, row) =>
                  setOpenApp({
                    connectionId,
                    fromTop: row?.getBoundingClientRect().top ?? null,
                  })
                }
              />
            </section>
          </HubEntrance>
        ) : null}
        <HubEntrance index={2} active={entering}>
          <HubAppSetupPanel mcpUrl={mcpUrl} onCreateToken={createToken} />
        </HubEntrance>
      </div>
      <HubEntrance index={1} active={entering}>
        {renderDevices ? renderDevices(nodes) : <AppDevices nodes={nodes} />}
      </HubEntrance>
      {opened ? (
        <HubAppSheet
          key={opened.connectionId}
          connection={opened}
          laterPermissions={overview.laterPermissions}
          nodes={nodes}
          fromTop={openApp?.fromTop ?? null}
          open
          onOpenChange={(open) => {
            if (!open) setOpenApp(null);
          }}
        />
      ) : null}
      {tokenAttempt > 0 ? (
        <HubAppTokenDialog
          key={tokenAttempt}
          mcpUrl={mcpUrl}
          laterPermissions={overview.laterPermissions}
          nodes={nodes}
          accountLabels={keepsAccountLabels(connections)}
          open={creatingToken}
          onOpenChange={setCreatingToken}
        />
      ) : null}
    </div>
  );
}

/** Where apps can work: every device with its own switch, off until its owner turns it on. */
function AppDevices({ nodes }: { readonly nodes: ReadonlyArray<HubAppNode> }) {
  const t = useTranslation(hubAppsMessages);
  return (
    <section>
      <HubSectionHeading title={t("page.devices")} />
      {nodes.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("page.noDevices")}</p>
      ) : (
        <ul role="list" className={cn(HUB_SURFACE_CLASS_NAME, "divide-y divide-border/50")}>
          {nodes.map((node) => (
            <li key={node.nodeId} className="flex min-w-0 items-center gap-3 px-4 py-3">
              <span
                aria-hidden
                className={cn(
                  "flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted",
                  node.status === "offline" && "text-muted-foreground",
                )}
              >
                <DeviceIcon
                  environmentId={EnvironmentId.make(node.environmentId)}
                  label={node.label}
                  className="size-4.5"
                />
              </span>
              <HubAppDeviceSwitch
                node={node}
                title={
                  <span className="mb-0.5 block truncate font-medium text-sm">{node.label}</span>
                }
                className="flex-1"
              />
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-muted-foreground text-xs leading-relaxed">{t("page.devicesNote")}</p>
    </section>
  );
}

function LoadingOverview() {
  const t = useTranslation(hubAppsMessages);
  return (
    <div className={PAGE_GRID_CLASS_NAME}>
      <p role="status" className="sr-only">
        {t("page.loading")}
      </p>
      <Skeleton className="h-96 w-full rounded-2xl" />
      <Skeleton className="h-40 w-full rounded-2xl" />
    </div>
  );
}

function StaleOverviewNotice() {
  const t = useTranslation(hubAppsMessages);
  return (
    <Alert variant="warning" role="status" className="mb-6">
      <TriangleAlertIcon aria-hidden />
      <AlertDescription>{t("page.stale")}</AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={() => void refreshHubApps()}>
          {t("common.tryAgain")}
        </Button>
      </AlertAction>
    </Alert>
  );
}

function LoadFailure() {
  const t = useTranslation(hubAppsMessages);
  return (
    <Empty className="min-h-64">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <TriangleAlertIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{t("page.failedTitle")}</EmptyTitle>
        <EmptyDescription role="alert">{t("page.failed")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={() => void refreshHubApps()}>
          <RefreshCwIcon aria-hidden /> {t("common.tryAgain")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function UnsupportedHub() {
  const t = useTranslation(hubAppsMessages);
  return (
    <Empty className="min-h-64">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <BlocksIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{t("page.unsupportedTitle")}</EmptyTitle>
        <EmptyDescription>{t("page.unsupported")}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
