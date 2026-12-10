import { SourceControlPreferences } from "./SourceControlPreferences";
import { isSecretReference, malformedSecretReferenceProvider } from "@ryco/shared/secretReferences";
import { SecretReferenceStatus, SecretResolutionNotice } from "./SecretReferenceStatus";
import { GitWritingSettingsSection } from "./GitWritingStyleSettings";
import { KeyRoundIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { Option } from "effect";
import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsSecurityMessages } from "@ryco/client-runtime/i18n/messages/settingsSecurity";
import { settingsSourceControlMessages } from "@ryco/client-runtime/i18n/messages/settingsSourceControl";
import { type FormEvent, type ReactNode, useState } from "react";
import { useMutation } from "~/rpc/useMutation";
import { invalidateAtlassian, useAtlassianConnections } from "~/rpc/useAtlassian";
import type {
  AtlassianConnectionSummary,
  EnvironmentId,
  SourceControlProviderKind,
  SourceControlDiscoveryResult,
  SourceControlProviderAuth,
  SourceControlProviderDiscoveryItem,
  VcsDriverKind,
  VcsDiscoveryItem,
} from "@ryco/contracts";

import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import {
  refreshSourceControlDiscovery,
  useSourceControlDiscovery,
} from "../../lib/sourceControlDiscoveryState";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  AtlassianJiraIcon,
  AzureDevOpsIcon,
  BitbucketIcon,
  ForgejoIcon,
  GitHubIcon,
  GitIcon,
  GitLabIcon,
  JujutsuIcon,
  type Icon,
} from "../Icons";
import { LinearConfiguration } from "./LinearSettings";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import {
  SettingsBlock,
  SettingsEmpty,
  SettingsField,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { readEnvironmentConnection } from "~/environments/runtime";
import { usePrimaryEnvironmentId } from "~/environments/primary";
import { useSettingsEditingScope, useSettingsTarget } from "../../settingsTarget";
import { errorMessage } from "~/lib/errorMessage";

const EMPTY_DISCOVERY_RESULT: SourceControlDiscoveryResult = {
  versionControlSystems: [],
  sourceControlProviders: [],
};

const SOURCE_CONTROL_PROVIDER_ICONS: Partial<Record<SourceControlProviderKind, Icon>> = {
  github: GitHubIcon,
  gitlab: GitLabIcon,
  forgejo: ForgejoIcon,
  "azure-devops": AzureDevOpsIcon,
  bitbucket: BitbucketIcon,
};

const VCS_ICONS: Partial<Record<VcsDriverKind, Icon>> = {
  git: GitIcon,
  jj: JujutsuIcon,
};

const SOURCE_CONTROL_SKELETON_ROWS = ["primary", "secondary"] as const;

type SourceControlTranslator = Translator<typeof settingsSourceControlMessages.source>;

function optionLabel(value: Option.Option<string>): string | null {
  return Option.getOrNull(value);
}

function isProviderDiscoveryItem(
  item: VcsDiscoveryItem | SourceControlProviderDiscoveryItem,
): item is SourceControlProviderDiscoveryItem {
  return "auth" in item;
}

function isVcsNotReady(item: VcsDiscoveryItem | SourceControlProviderDiscoveryItem): boolean {
  return !isProviderDiscoveryItem(item) && !item.implemented;
}

function RedactedAccount(props: { readonly account: string | null }) {
  const t = useTranslation(settingsSourceControlMessages);
  return (
    <RedactedSensitiveText
      value={props.account}
      ariaLabel={t("account.toggle")}
      revealTooltip={t("account.reveal")}
      hideTooltip={t("account.hide")}
    />
  );
}

function itemStatusDot(item: VcsDiscoveryItem | SourceControlProviderDiscoveryItem): string {
  if (isVcsNotReady(item)) return "bg-muted-foreground/35";
  if (item.status !== "available") return "bg-warning";
  if (isProviderDiscoveryItem(item) && item.auth.status !== "authenticated") return "bg-warning";
  return "bg-success";
}

function SourceControlItemMark({
  item,
}: {
  readonly item: VcsDiscoveryItem | SourceControlProviderDiscoveryItem;
}) {
  const dotClassName = itemStatusDot(item);
  const Icon = isProviderDiscoveryItem(item)
    ? SOURCE_CONTROL_PROVIDER_ICONS[item.kind]
    : VCS_ICONS[item.kind];

  if (!Icon) {
    return <span className={cn("size-2 shrink-0 rounded-full", dotClassName)} aria-hidden />;
  }

  return (
    <span className="relative inline-flex size-5 shrink-0 items-center justify-center">
      <Icon className="size-4.5 text-foreground/80" aria-hidden />
      <span
        className={cn(
          "pointer-events-none absolute -left-0.5 -top-0.5 size-2 rounded-full ring-2 ring-background",
          dotClassName,
        )}
        aria-hidden
      />
    </span>
  );
}

function itemSummary({
  item,
  auth,
  authAccount,
  authHost,
  t,
}: {
  readonly item: VcsDiscoveryItem | SourceControlProviderDiscoveryItem;
  readonly auth: SourceControlProviderAuth | null;
  readonly authAccount: string | null;
  readonly authHost: string | null;
  readonly t: SourceControlTranslator;
}) {
  if (isVcsNotReady(item)) {
    return <span>{t("discovery.comingSoon", { label: item.label })}</span>;
  }

  if (item.status !== "available") {
    return <span>{t("discovery.notAvailable", { hint: item.installHint })}</span>;
  }

  if (auth) {
    if (auth.status === "authenticated") {
      const account = authAccount ? <RedactedAccount key="account" account={authAccount} /> : null;
      const host = authHost ? (
        <code key="host" className="rounded bg-muted px-1 py-px text-[11px] text-muted-foreground">
          {authHost}
        </code>
      ) : null;
      if (account && host) return <>{t.rich("discovery.authenticatedAsOn", { account, host })}</>;
      if (account) return <>{t.rich("discovery.authenticatedAs", { account })}</>;
      if (host) return <>{t.rich("discovery.authenticatedOn", { host })}</>;
      return <span>{t("discovery.authenticated")}</span>;
    }

    if (!item.executable) {
      return <span>{item.installHint}</span>;
    }

    if (auth.status === "unauthenticated") {
      return (
        <span>
          {t.rich("discovery.unauthenticated", {
            label: item.label,
            executable: (
              <code key="executable" className="rounded bg-muted px-1 py-px text-[11px]">
                {item.executable}
              </code>
            ),
          })}
        </span>
      );
    }
    return (
      <span>
        {t("discovery.unverified", {
          label: item.label,
          detail: optionLabel(auth.detail) ?? item.installHint,
        })}
      </span>
    );
  }

  return <span>{t("discovery.available")}</span>;
}

function DiscoveryItemRow({
  item,
  onRescan,
}: {
  readonly item: VcsDiscoveryItem | SourceControlProviderDiscoveryItem;
  readonly onRescan: () => void;
}) {
  const t = useTranslation(settingsSourceControlMessages);
  const version = optionLabel(item.version);
  const auth = isProviderDiscoveryItem(item) ? item.auth : null;
  const authAccount = auth ? optionLabel(auth.account) : null;
  const authHost = auth ? optionLabel(auth.host) : null;

  const readiness = discoveryReadiness(item, t);

  return (
    <SettingsRow
      className={cn(isVcsNotReady(item) && "opacity-80")}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <SourceControlItemMark item={item} />
          <span className="truncate">{item.label}</span>
        </span>
      }
      description={
        <span className="flex min-w-0 flex-wrap items-center gap-x-1">
          {itemSummary({ item, auth, authAccount, authHost, t })}
          {isProviderDiscoveryItem(item)
            ? item.secretReferences?.map((resolution) => (
                <SecretResolutionNotice
                  key={resolution.variable}
                  resolution={resolution}
                  onResolved={onRescan}
                />
              ))
            : null}
        </span>
      }
      control={
        <>
          {version ? (
            <code className="font-mono text-[11px] text-muted-foreground">{version}</code>
          ) : null}
          <Badge
            size="sm"
            variant={readiness.variant}
            aria-label={t("discovery.badgeLabel", { label: item.label, status: readiness.label })}
          >
            {readiness.label}
          </Badge>
        </>
      }
    />
  );
}

function discoveryReadiness(
  item: VcsDiscoveryItem | SourceControlProviderDiscoveryItem,
  t: SourceControlTranslator,
): {
  readonly label: string;
  readonly variant: "success" | "warning" | "outline";
} {
  if (isVcsNotReady(item)) return { label: t("readiness.comingSoon"), variant: "outline" };
  if (item.status !== "available") {
    return { label: t("readiness.notInstalled"), variant: "outline" };
  }
  if (isProviderDiscoveryItem(item)) {
    if (item.auth.status === "unauthenticated")
      return { label: t("readiness.notSignedIn"), variant: "warning" };
    if (item.auth.status !== "authenticated") {
      return { label: t("readiness.unverified"), variant: "outline" };
    }
  }
  return { label: t("readiness.ready"), variant: "success" };
}

function SourceControlSectionSkeleton({
  title,
  headerAction,
}: {
  readonly title: string;
  readonly headerAction?: ReactNode;
}) {
  return (
    <SettingsSection title={title} headerAction={headerAction}>
      {SOURCE_CONTROL_SKELETON_ROWS.map((row) => (
        <div key={row} className="border-t border-border/60 px-4 py-3.5 first:border-t-0 sm:px-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center gap-2">
                <span className="relative inline-flex size-5 shrink-0 items-center justify-center">
                  <Skeleton className="size-4.5 rounded-md" />
                  <Skeleton
                    className="pointer-events-none absolute -left-0.5 -top-0.5 size-2 rounded-full ring-2 ring-background"
                    aria-hidden
                  />
                </span>
                <Skeleton className="h-4 w-28 rounded-full" />
                <Skeleton className="h-5 w-14 rounded-full" />
              </div>
              <Skeleton className="h-3 w-full max-w-xs rounded-full" />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Skeleton className="size-7 rounded-md" />
              <Skeleton className="h-5 w-9 rounded-full" />
            </div>
          </div>
        </div>
      ))}
    </SettingsSection>
  );
}

function statusBadgeVariant(
  status: AtlassianConnectionSummary["status"],
): "success" | "warning" | "error" | "outline" {
  switch (status) {
    case "connected":
      return "success";
    case "needs_reauth":
      return "warning";
    case "invalid":
      return "error";
    case "revoked":
      return "outline";
  }
}

function AtlassianProductIcon(props: {
  readonly products: AtlassianConnectionSummary["products"];
  readonly className?: string;
}) {
  if (props.products.includes("bitbucket")) {
    return <BitbucketIcon className={props.className} aria-hidden />;
  }
  return <AtlassianJiraIcon className={props.className} aria-hidden />;
}

function AtlassianConfiguration({
  environmentId,
}: {
  readonly environmentId: EnvironmentId | null;
}) {
  const t = useTranslation(settingsSourceControlMessages);
  const securityT = useTranslation(settingsSecurityMessages);
  const secretDescription = t("atlassian.secretDescription", {
    hint: securityT("secretReference.hint"),
  });
  // oxlint-disable-next-line ryco/no-untranslated-text -- product name as the default label
  const [bitbucketLabel, setBitbucketLabel] = useState("Bitbucket");
  const [bitbucketEmail, setBitbucketEmail] = useState("");
  const [bitbucketToken, setBitbucketToken] = useState("");
  // oxlint-disable-next-line ryco/no-untranslated-text -- product name as the default label
  const [jiraLabel, setJiraLabel] = useState("Jira");
  const [jiraEmail, setJiraEmail] = useState("");
  const [jiraSiteUrl, setJiraSiteUrl] = useState("");
  const [jiraToken, setJiraToken] = useState("");
  const [adding, setAdding] = useState<"bitbucket" | "jira" | null>(null);

  const connection = environmentId ? readEnvironmentConnection(environmentId) : null;
  const client = connection?.client ?? null;
  const connectionsQuery = useAtlassianConnections({
    environmentId,
    enabled: client !== null,
  });

  const saveTokenMutation = useMutation({
    mutationFn: async () => {
      if (!client) throw new Error(t("atlassian.noConnection"));
      return client.atlassian.saveManualBitbucketToken({
        label: bitbucketLabel.trim(),
        email: bitbucketEmail.trim(),
        token: bitbucketToken.trim(),
        isDefault: true,
      });
    },
    onSuccess: () => {
      // oxlint-disable-next-line ryco/no-untranslated-text -- product name as the default label
      setBitbucketLabel("Bitbucket");
      setBitbucketEmail("");
      setBitbucketToken("");
      setAdding(null);
      invalidateAtlassian({ environmentId });
      void refreshSourceControlDiscovery({ environmentId });
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: t("atlassian.bitbucketSaved"),
          description: t("atlassian.bitbucketSavedDescription"),
        }),
      );
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("atlassian.bitbucketSaveFailed"),
          description: errorMessage(error, t("atlassian.tokenNotSaved")),
        }),
      );
    },
  });

  const saveJiraTokenMutation = useMutation({
    mutationFn: async () => {
      if (!client) throw new Error(t("atlassian.noConnection"));
      return client.atlassian.saveManualJiraToken({
        label: jiraLabel.trim(),
        email: jiraEmail.trim(),
        siteUrl: jiraSiteUrl.trim(),
        token: jiraToken.trim(),
        isDefault: true,
      });
    },
    onSuccess: () => {
      // oxlint-disable-next-line ryco/no-untranslated-text -- product name as the default label
      setJiraLabel("Jira");
      setJiraEmail("");
      setJiraSiteUrl("");
      setJiraToken("");
      setAdding(null);
      invalidateAtlassian({ environmentId });
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: t("atlassian.jiraSaved"),
          description: t("atlassian.jiraSavedDescription"),
        }),
      );
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("atlassian.jiraSaveFailed"),
          description: errorMessage(error, t("atlassian.tokenNotSaved")),
        }),
      );
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: async (item: AtlassianConnectionSummary) => {
      if (!client) throw new Error(t("atlassian.noConnection"));
      return client.atlassian.disconnect({ connectionId: item.connectionId });
    },
    onSuccess: () => {
      invalidateAtlassian({ environmentId });
      void refreshSourceControlDiscovery({ environmentId });
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: t("atlassian.deleteFailed"),
          description: errorMessage(error, t("atlassian.notChanged")),
        }),
      );
    },
  });

  const canSubmit =
    client !== null &&
    bitbucketLabel.trim().length > 0 &&
    bitbucketEmail.trim().length > 0 &&
    bitbucketToken.trim().length > 0 &&
    malformedSecretReferenceProvider(bitbucketToken) === null &&
    !saveTokenMutation.isPending;

  const canSubmitJira =
    client !== null &&
    jiraLabel.trim().length > 0 &&
    jiraEmail.trim().length > 0 &&
    jiraSiteUrl.trim().length > 0 &&
    jiraToken.trim().length > 0 &&
    malformedSecretReferenceProvider(jiraToken) === null &&
    !saveJiraTokenMutation.isPending;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    saveTokenMutation.mutate();
  };

  const handleJiraSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmitJira) return;
    saveJiraTokenMutation.mutate();
  };

  const items = connectionsQuery.data ?? [];
  const connectionsPending = connectionsQuery.data === null && !connectionsQuery.isError;

  return (
    <SettingsSection
      // oxlint-disable-next-line ryco/no-untranslated-text -- product name
      title="Atlassian"
      description={t("atlassian.description")}
      headerAction={
        <>
          <Button
            size="xs"
            variant={adding === "bitbucket" ? "secondary" : "outline"}
            aria-expanded={adding === "bitbucket"}
            onClick={() => setAdding((current) => (current === "bitbucket" ? null : "bitbucket"))}
          >
            <BitbucketIcon className="size-3.5" aria-hidden />
            {t("atlassian.addBitbucket")}
          </Button>
          <Button
            size="xs"
            variant={adding === "jira" ? "secondary" : "outline"}
            aria-expanded={adding === "jira"}
            onClick={() => setAdding((current) => (current === "jira" ? null : "jira"))}
          >
            <AtlassianJiraIcon className="size-3.5" aria-hidden />
            {t("atlassian.addJira")}
          </Button>
        </>
      }
    >
      {adding === "bitbucket" ? (
        <SettingsBlock className="settings-subsections-enter bg-muted/30">
          <form className="grid gap-3 sm:grid-cols-2" onSubmit={handleSubmit}>
            <SettingsField label={t("atlassian.label")} htmlFor="bitbucket-token-label">
              <Input
                id="bitbucket-token-label"
                size="sm"
                value={bitbucketLabel}
                autoComplete="organization"
                onChange={(event) => setBitbucketLabel(event.currentTarget.value)}
                // oxlint-disable-next-line ryco/no-untranslated-text -- product name
                placeholder="Bitbucket"
              />
            </SettingsField>
            <SettingsField label={t("atlassian.email")} htmlFor="bitbucket-token-email">
              <Input
                id="bitbucket-token-email"
                size="sm"
                type="email"
                value={bitbucketEmail}
                autoComplete="username"
                onChange={(event) => setBitbucketEmail(event.currentTarget.value)}
                placeholder={t("atlassian.emailPlaceholder")}
              />
            </SettingsField>
            <SettingsField
              label={t("atlassian.appPassword")}
              htmlFor="bitbucket-token-secret"
              className="sm:col-span-2"
              description={secretDescription}
            >
              <Input
                id="bitbucket-token-secret"
                size="sm"
                type={isSecretReference(bitbucketToken.trim()) ? "text" : "password"}
                value={bitbucketToken}
                autoComplete="current-password"
                onChange={(event) => setBitbucketToken(event.currentTarget.value)}
                placeholder={t("atlassian.appPasswordPlaceholder")}
              />
              <SecretReferenceStatus value={bitbucketToken} />
            </SettingsField>
            <div className="flex justify-end gap-2 sm:col-span-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(null)}>
                {t("atlassian.cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={!canSubmit}>
                {saveTokenMutation.isPending ? <Spinner className="size-3" /> : null}
                {t("atlassian.saveToken")}
              </Button>
            </div>
          </form>
        </SettingsBlock>
      ) : null}

      {adding === "jira" ? (
        <SettingsBlock className="settings-subsections-enter bg-muted/30">
          <form className="grid gap-3 sm:grid-cols-2" onSubmit={handleJiraSubmit}>
            <SettingsField label={t("atlassian.label")} htmlFor="jira-token-label">
              <Input
                id="jira-token-label"
                size="sm"
                value={jiraLabel}
                autoComplete="organization"
                onChange={(event) => setJiraLabel(event.currentTarget.value)}
                // oxlint-disable-next-line ryco/no-untranslated-text -- product name
                placeholder="Jira"
              />
            </SettingsField>
            <SettingsField label={t("atlassian.email")} htmlFor="jira-token-email">
              <Input
                id="jira-token-email"
                size="sm"
                type="email"
                value={jiraEmail}
                autoComplete="username"
                onChange={(event) => setJiraEmail(event.currentTarget.value)}
                placeholder={t("atlassian.emailPlaceholder")}
              />
            </SettingsField>
            <SettingsField
              label={t("atlassian.siteUrl")}
              htmlFor="jira-site-url"
              className="sm:col-span-2"
            >
              <Input
                id="jira-site-url"
                size="sm"
                value={jiraSiteUrl}
                inputMode="url"
                autoComplete="url"
                onChange={(event) => setJiraSiteUrl(event.currentTarget.value)}
                placeholder={t("atlassian.siteUrlPlaceholder")}
              />
            </SettingsField>
            <SettingsField
              label={t("atlassian.apiToken")}
              htmlFor="jira-token-secret"
              className="sm:col-span-2"
              description={secretDescription}
            >
              <Input
                id="jira-token-secret"
                size="sm"
                type={isSecretReference(jiraToken.trim()) ? "text" : "password"}
                value={jiraToken}
                autoComplete="current-password"
                onChange={(event) => setJiraToken(event.currentTarget.value)}
                placeholder={t("atlassian.apiTokenPlaceholder")}
              />
              <SecretReferenceStatus value={jiraToken} />
            </SettingsField>
            <div className="flex justify-end gap-2 sm:col-span-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(null)}>
                {t("atlassian.cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={!canSubmitJira}>
                {saveJiraTokenMutation.isPending ? <Spinner className="size-3" /> : null}
                {t("atlassian.saveToken")}
              </Button>
            </div>
          </form>
        </SettingsBlock>
      ) : null}

      {connectionsPending ? (
        <SettingsBlock className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" />
          {t("atlassian.loading")}
        </SettingsBlock>
      ) : items.length === 0 ? (
        <SettingsEmpty
          icon={<KeyRoundIcon />}
          title={t("atlassian.emptyTitle")}
          description={t("atlassian.emptyDescription")}
          className="py-8"
        />
      ) : (
        items.map((item) => (
          <SettingsRow
            key={item.connectionId}
            title={
              <span className="flex min-w-0 items-center gap-2">
                <AtlassianProductIcon
                  products={item.products}
                  className="size-4 shrink-0 text-foreground/80"
                />
                <span className="truncate">{item.label}</span>
                <Badge variant={statusBadgeVariant(item.status)} size="sm">
                  {t(`atlassian.status.${item.status}`)}
                </Badge>
                <Badge variant="outline" size="sm">
                  {t(`atlassian.kind.${item.kind}`)}
                </Badge>
              </span>
            }
            description={
              <span className="flex min-w-0 flex-wrap items-center gap-x-1">
                {item.accountEmail ? (
                  <RedactedAccount account={item.accountEmail} />
                ) : (
                  <span>{t("atlassian.noEmail")}</span>
                )}
                <span aria-hidden>·</span>
                <span>{item.capabilities.join(" · ")}</span>
              </span>
            }
            control={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className="text-muted-foreground hover:text-destructive-foreground"
                aria-label={t("atlassian.delete", { label: item.label })}
                disabled={disconnectMutation.isPending || item.readonly}
                onClick={() => disconnectMutation.mutate(item)}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            }
          />
        ))
      )}
    </SettingsSection>
  );
}

/** The frozen phone tier's Source control section: this app's and the device's rows. */
export function SourceControlSettingsPanel() {
  const scope = useSettingsEditingScope();
  return scope === "client" ? (
    <SettingsPageContainer>
      <SourceControlPreferences />
    </SettingsPageContainer>
  ) : (
    <NodeSourceControlSettingsPanel />
  );
}

/**
 * The device's Git tools, hosting accounts and, unless the page shows it on its
 * own, its writing settings.
 */
export function NodeSourceControlSettingsPanel({
  includeWriting = true,
}: {
  /** The settings page shows writing first, under Git & pull requests › Writing. */
  readonly includeWriting?: boolean;
} = {}) {
  const t = useTranslation(settingsSourceControlMessages);
  const scope = useSettingsEditingScope();
  const settingsTarget = useSettingsTarget();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = settingsTarget?.environmentId ?? primaryEnvironmentId;
  const discovery = useSourceControlDiscovery({ environmentId });

  const result = discovery.data ?? EMPTY_DISCOVERY_RESULT;
  const isInitialScanPending = discovery.isPending && discovery.data === null;
  const handleScan = () => {
    void refreshSourceControlDiscovery({ environmentId });
  };
  const scanButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            className="size-5 rounded-sm p-0 text-muted-foreground hover:text-foreground"
            onClick={handleScan}
            disabled={discovery.isPending}
            aria-label={t("discovery.rescanLabel")}
          >
            <RefreshCwIcon className={cn("size-3", discovery.isPending && "animate-spin")} />
          </Button>
        }
      />
      <TooltipPopup side="top">{t("discovery.rescanTooltip")}</TooltipPopup>
    </Tooltip>
  );

  if (isInitialScanPending) {
    return (
      <SettingsPageContainer>
        <SourceControlSectionSkeleton
          title={t("discovery.versionControl")}
          headerAction={scanButton}
        />
        <SourceControlSectionSkeleton title={t("discovery.hostingAccounts")} />
        {/* Node settings, not discovery results: never wait for the scan. */}
        {includeWriting ? <GitWritingSettingsSection /> : null}
      </SettingsPageContainer>
    );
  }

  const hasVcsItems = result.versionControlSystems.length > 0;
  const hasProviderItems = result.sourceControlProviders.length > 0;
  const hasDiscoveryItems = hasVcsItems || hasProviderItems;

  return (
    <SettingsPageContainer>
      {scope === "all" && <SourceControlPreferences />}
      {hasDiscoveryItems ? null : (
        <SettingsSection title={t("discovery.hostingAccounts")}>
          <SettingsEmpty
            icon={<GitIcon className="size-4" />}
            title={t("discovery.nothingTitle")}
            description={t("discovery.nothingDescription")}
            action={
              <Button type="button" size="xs" onClick={handleScan} disabled={discovery.isPending}>
                <RefreshCwIcon className={cn("size-3", discovery.isPending && "animate-spin")} />
                {t("discovery.scan")}
              </Button>
            }
          />
        </SettingsSection>
      )}

      {hasVcsItems ? (
        <SettingsSection title={t("discovery.versionControl")} headerAction={scanButton}>
          {result.versionControlSystems.map((item) => (
            <DiscoveryItemRow key={`vcs:${item.kind}`} item={item} onRescan={handleScan} />
          ))}
        </SettingsSection>
      ) : null}

      {hasDiscoveryItems ? (
        <SettingsSection
          title={t("discovery.hostingAccounts")}
          description={t("discovery.hostingAccountsDescription")}
          headerAction={hasVcsItems ? null : scanButton}
        >
          {hasProviderItems ? (
            result.sourceControlProviders.map((item) => (
              <DiscoveryItemRow key={`provider:${item.kind}`} item={item} onRescan={handleScan} />
            ))
          ) : (
            <SettingsBlock className="text-xs leading-relaxed text-muted-foreground">
              {discovery.error ?? t("discovery.noProviders")}
            </SettingsBlock>
          )}
        </SettingsSection>
      ) : null}

      {includeWriting ? <GitWritingSettingsSection /> : null}

      <AtlassianConfiguration environmentId={environmentId} />
      <LinearConfiguration environmentId={environmentId} />
    </SettingsPageContainer>
  );
}
