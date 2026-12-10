import { WS_METHODS, type EnvironmentId } from "@ryco/contracts";
import { settingsAgentControlMessages } from "@ryco/client-runtime/i18n/messages/settingsAgentControl";
import { KeyRoundIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { useHostedRpcCapability } from "~/hostedHub/capabilities";
import { errorMessage } from "~/lib/errorMessage";
import { useLinearApiKeyMutations, useLinearConnection } from "~/rpc/useIssues";

import { useTranslation } from "../../i18n";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  SettingsBlock,
  SettingsEmpty,
  SettingsField,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";

/** The product's name and its key format: the same in every language. */
const LINEAR = "Linear";
const LINEAR_KEY_SAMPLE = "lin_api_…";

/**
 * The node's Linear workspace for the Issues page. The key is typed here once
 * and goes straight to the node's secret store (after Linear accepts it); no
 * read ever returns it, so this section only shows who it signs in as.
 */
export function LinearConfiguration(props: { readonly environmentId: EnvironmentId | null }) {
  const t = useTranslation(settingsAgentControlMessages);
  const { environmentId } = props;
  const capability = useHostedRpcCapability(WS_METHODS.linearGetConnection, environmentId);
  const connection = useLinearConnection({ environmentId, enabled: capability.allowed });
  const { save, remove } = useLinearApiKeyMutations(environmentId);
  const [adding, setAdding] = useState(false);
  const [apiKey, setApiKey] = useState("");

  if (!capability.allowed) return null;

  const summary = connection.data;
  const canSubmit = apiKey.trim().length > 0 && !save.isPending;
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    save.mutate(apiKey, {
      onSuccess: (next) => {
        setApiKey("");
        setAdding(false);
        toastManager.add({
          type: "success",
          title: t("linear.toast.connected"),
          description: next.organizationName
            ? t("linear.toast.connectedOrganization", { organization: next.organizationName })
            : t("linear.toast.connectedDescription"),
        });
      },
      onError: (error) => {
        // The key never comes back: only the reason it was refused.
        setApiKey("");
        toastManager.add({
          type: "error",
          title: t("linear.toast.notSaved"),
          description: errorMessage(error, t("linear.toast.notAccepted")),
        });
      },
    });
  };

  return (
    <SettingsSection
      title={LINEAR}
      description={t("linear.description")}
      headerAction={
        summary?.connected ? null : (
          <Button
            size="xs"
            variant={adding ? "secondary" : "outline"}
            aria-expanded={adding}
            onClick={() => setAdding((current) => !current)}
          >
            <KeyRoundIcon className="size-3.5" aria-hidden />
            {summary?.error ? t("linear.replaceKey") : t("linear.addKey")}
          </Button>
        )
      }
    >
      {adding ? (
        <SettingsBlock className="settings-subsections-enter bg-muted/30">
          <form className="grid gap-3" onSubmit={handleSubmit}>
            <SettingsField
              label={t("linear.apiKey")}
              htmlFor="linear-api-key"
              description={t("linear.apiKeyDescription")}
            >
              <Input
                id="linear-api-key"
                size="sm"
                type="password"
                value={apiKey}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setApiKey(event.currentTarget.value)}
                placeholder={LINEAR_KEY_SAMPLE}
              />
            </SettingsField>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setApiKey("");
                  setAdding(false);
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" size="sm" disabled={!canSubmit}>
                {save.isPending ? <Spinner className="size-3" /> : null}
                {t("linear.saveKey")}
              </Button>
            </div>
          </form>
        </SettingsBlock>
      ) : null}

      {summary === null ? (
        connection.isError ? (
          <SettingsBlock className="text-destructive text-xs">
            {errorMessage(connection.error, t("linear.readFailed"))}
          </SettingsBlock>
        ) : (
          <SettingsBlock className="flex items-center gap-2 text-muted-foreground text-xs">
            <Spinner className="size-3.5" />
            {t("linear.reading")}
          </SettingsBlock>
        )
      ) : summary.connected || summary.error ? (
        <SettingsRow
          title={
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">{summary.organizationName ?? LINEAR}</span>
              <Badge variant={summary.connected ? "success" : "error"} size="sm">
                {summary.connected ? t("linear.connected") : t("linear.notWorking")}
              </Badge>
            </span>
          }
          description={
            summary.connected
              ? [
                  summary.accountName
                    ? t("linear.signedInAs", { account: summary.accountName })
                    : null,
                  summary.teams.length > 0
                    ? summary.teams.map((team) => team.key).join(" · ")
                    : null,
                ]
                  .filter((part) => part !== null)
                  .join(" — ")
              : summary.error
          }
          control={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              className="text-muted-foreground hover:text-destructive-foreground"
              aria-label={t("linear.removeLabel")}
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(undefined, {
                  onError: (error) =>
                    toastManager.add({
                      type: "error",
                      title: t("linear.toast.notRemoved"),
                      description: errorMessage(error, t("linear.toast.notChanged")),
                    }),
                })
              }
            >
              <Trash2Icon className="size-3.5" />
            </Button>
          }
        />
      ) : (
        <SettingsEmpty
          icon={<KeyRoundIcon />}
          title={t("linear.emptyTitle")}
          description={t("linear.emptyDescription")}
          className="py-8"
        />
      )}
    </SettingsSection>
  );
}
