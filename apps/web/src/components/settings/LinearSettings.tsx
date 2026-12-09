import { WS_METHODS, type EnvironmentId } from "@ryco/contracts";
import { KeyRoundIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { useHostedRpcCapability } from "~/hostedHub/capabilities";
import { errorMessage } from "~/lib/errorMessage";
import { useLinearApiKeyMutations, useLinearConnection } from "~/rpc/useIssues";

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

/**
 * The node's Linear workspace for the Issues page. The key is typed here once
 * and goes straight to the node's secret store (after Linear accepts it); no
 * read ever returns it, so this section only shows who it signs in as.
 */
export function LinearConfiguration(props: { readonly environmentId: EnvironmentId | null }) {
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
          title: "Linear connected",
          description: next.organizationName
            ? `Issues from ${next.organizationName} now show on the Issues page.`
            : "Linear issues now show on the Issues page.",
        });
      },
      onError: (error) => {
        // The key never comes back: only the reason it was refused.
        setApiKey("");
        toastManager.add({
          type: "error",
          title: "Linear key not saved",
          description: errorMessage(error, "Linear did not accept the key."),
        });
      },
    });
  };

  return (
    <SettingsSection
      title="Linear"
      description="A Linear API key lets the Issues page list, read and comment on your workspace's issues. It stays in this device's secret store."
      headerAction={
        summary?.connected ? null : (
          <Button
            size="xs"
            variant={adding ? "secondary" : "outline"}
            aria-expanded={adding}
            onClick={() => setAdding((current) => !current)}
          >
            <KeyRoundIcon className="size-3.5" aria-hidden />
            {summary?.error ? "Replace key" : "Add key"}
          </Button>
        )
      }
    >
      {adding ? (
        <SettingsBlock className="settings-subsections-enter bg-muted/30">
          <form className="grid gap-3" onSubmit={handleSubmit}>
            <SettingsField
              label="API key"
              htmlFor="linear-api-key"
              description="Create one under Linear › Settings › Security & access. Stored in this device's server secret store, never in the browser."
            >
              <Input
                id="linear-api-key"
                size="sm"
                type="password"
                value={apiKey}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setApiKey(event.currentTarget.value)}
                placeholder="lin_api_…"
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
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={!canSubmit}>
                {save.isPending ? <Spinner className="size-3" /> : null}
                Save key
              </Button>
            </div>
          </form>
        </SettingsBlock>
      ) : null}

      {summary === null ? (
        connection.isError ? (
          <SettingsBlock className="text-destructive text-xs">
            {errorMessage(connection.error, "Couldn’t read the Linear connection.")}
          </SettingsBlock>
        ) : (
          <SettingsBlock className="flex items-center gap-2 text-muted-foreground text-xs">
            <Spinner className="size-3.5" />
            Reading the Linear connection
          </SettingsBlock>
        )
      ) : summary.connected || summary.error ? (
        <SettingsRow
          title={
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate">{summary.organizationName ?? "Linear"}</span>
              <Badge variant={summary.connected ? "success" : "error"} size="sm">
                {summary.connected ? "Connected" : "Not working"}
              </Badge>
            </span>
          }
          description={
            summary.connected
              ? [
                  summary.accountName ? `Signed in as ${summary.accountName}` : null,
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
              aria-label="Remove the Linear key"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(undefined, {
                  onError: (error) =>
                    toastManager.add({
                      type: "error",
                      title: "Linear key not removed",
                      description: errorMessage(error, "The key was not changed."),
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
          title="Linear isn’t connected"
          description="Add an API key to show Linear issues next to the repository's and Jira's."
          className="py-8"
        />
      )}
    </SettingsSection>
  );
}
