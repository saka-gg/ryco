import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { SessionImportSource } from "@ryco/contracts";
import { settingsDataMessages } from "@ryco/client-runtime/i18n/messages/settingsData";
import {
  buildConversationImportView,
  createConversationImportController,
  SESSION_IMPORT_SOURCES,
  sessionImportStoreLabel,
  type SessionImportClient,
  type SessionImportContinuationProvider,
} from "@ryco/client-runtime/state/sessionImport";
import { SearchIcon } from "lucide-react";

import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { SETTINGS_INSET_CLASS, SettingsBlock, SettingsNotice, SettingsRow } from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";

export interface SessionImportPanelProps {
  readonly nodeLabel: string;
  readonly allowed: boolean;
  readonly projects: readonly { id: string; name: string }[];
  readonly providerOptions: readonly SessionImportContinuationProvider[];
  readonly client: () => SessionImportClient;
}
/** Settings' conversation import: the shared controller's flow (`conversationImport.ts`). */
export function SessionImportPanel({
  nodeLabel,
  allowed,
  projects,
  providerOptions,
  client,
}: SessionImportPanelProps) {
  const t = useTranslation(settingsDataMessages);
  const [controller] = useState(createConversationImportController);
  useLayoutEffect(() => {
    controller.setInput({ allowed, projects, providerOptions, client });
  }, [controller, allowed, projects, providerOptions, client]);
  useEffect(() => () => controller.dispose(), [controller]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const view = buildConversationImportView(state, { allowed, projects, providerOptions });
  const { busy, activeStore, providers, provider: activeProvider, model: activeModel } = view;
  return (
    <div aria-label={t("import.groupLabel")} role="group">
      <SettingsRow
        title={t("import.source")}
        description={t("import.sourceDescription")}
        control={
          <>
            <SettingsSelect<SessionImportSource>
              ariaLabel={t("import.sourceLabel")}
              width="sm"
              value={state.source}
              disabled={busy}
              onValueChange={controller.setSource}
              options={SESSION_IMPORT_SOURCES}
            />
            <SettingsSelect
              ariaLabel={t("import.storeLabel")}
              value={activeStore?.key ?? ""}
              disabled={busy || !allowed}
              placeholder={t("import.storePlaceholder")}
              onValueChange={controller.setStore}
              options={state.stores.map((store) => ({
                value: store.key,
                label: sessionImportStoreLabel(store),
                triggerLabel: store.label,
              }))}
            />
          </>
        }
      />
      <SettingsBlock>
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-center"
          onSubmit={(event) => {
            event.preventDefault();
            void controller.find();
          }}
        >
          <Input
            aria-label={t("import.searchLabel")}
            placeholder={t("import.searchPlaceholder", { device: nodeLabel })}
            value={state.search}
            maxLength={200}
            disabled={busy}
            className="min-w-0 flex-1"
            onChange={(event) => controller.setSearch(event.target.value)}
          />
          <div className="flex shrink-0 items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={state.includeArchived}
                disabled={busy}
                onCheckedChange={(checked) => controller.setIncludeArchived(checked === true)}
              />
              {t("import.includeArchived")}
            </label>
            <Button type="submit" size="sm" variant="outline" disabled={!view.canFind}>
              <SearchIcon />
              {t("import.find")}
            </Button>
          </div>
        </form>
        {state.notices.length > 0 ? (
          <div role="status" className="mt-3 flex flex-col gap-2">
            {state.notices.map((notice) => (
              <SettingsNotice key={notice}>{notice}</SettingsNotice>
            ))}
          </div>
        ) : null}
      </SettingsBlock>
      {view.items.length > 0 ? (
        <SettingsBlock flush>
          <ul className="max-h-96 divide-y divide-border/60 overflow-y-auto">
            {view.items.map(({ item, status, tone, selected, selectable, recovery, ...row }) => (
              <li key={item.key} className={cn("flex gap-3 py-3", SETTINGS_INSET_CLASS)}>
                <Checkbox
                  className="mt-0.5"
                  aria-label={t("import.selectLabel", { title: item.title })}
                  disabled={busy || !selectable}
                  checked={selected}
                  onCheckedChange={(checked) => controller.setSelected(item.key, checked === true)}
                />
                <div className="min-w-0 flex-1">
                  <p className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-foreground">
                    <span className="min-w-0 break-words">{item.title}</span>
                    {item.archived ? (
                      <Badge variant="outline" size="sm">
                        {t("import.archived")}
                      </Badge>
                    ) : null}
                  </p>
                  <p className="mt-0.5 break-all text-xs text-muted-foreground">
                    {item.cwd || t("import.folderUnknown")} ·{" "}
                    {t("import.messages", { count: item.messageCount })}
                  </p>
                  {status ? (
                    <p
                      role="status"
                      className={cn(
                        "mt-1 text-xs",
                        tone === "success"
                          ? "text-success-foreground"
                          : tone === "warning"
                            ? "text-warning-foreground"
                            : "text-muted-foreground",
                      )}
                    >
                      {status}
                    </p>
                  ) : null}
                  {item.quarantined ? (
                    <div className="mt-2 flex flex-col items-start gap-2">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy || !allowed}
                        onClick={() => void controller.inspect(item.key)}
                      >
                        {t("import.inspect")}
                      </Button>
                      {recovery ? (
                        <div
                          aria-label={t("import.recoveryLabel", { title: item.title })}
                          className="flex flex-col items-start gap-1.5 text-xs text-muted-foreground"
                        >
                          <p role="status">{recovery.notice}</p>
                          {recovery.candidates.map((copy) => (
                            <p key={copy.id} className="break-all font-mono text-[11px]">
                              {t("import.copy", { id: copy.id, count: copy.messageCount })}
                            </p>
                          ))}
                          <div className="flex flex-wrap gap-2">
                            {row.canInspectNextPage ? (
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={busy || !allowed}
                                onClick={() => void controller.inspectNextPage(item.key)}
                              >
                                {t("import.inspectNext")}
                              </Button>
                            ) : null}
                            {row.canAdopt ? (
                              <Button
                                size="xs"
                                disabled={busy || !allowed}
                                onClick={() => void controller.adopt(item.key)}
                              >
                                {t("import.adopt")}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          {view.hasNextPage ? (
            <div className={cn("border-t border-border/60 py-2.5", SETTINGS_INSET_CLASS)}>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy || !allowed}
                onClick={() => void controller.nextPage()}
              >
                {t("import.searchNext")}
              </Button>
            </div>
          ) : null}
        </SettingsBlock>
      ) : null}
      <SettingsRow
        title={t("import.project")}
        description={t("import.projectDescription")}
        status={!projects.length ? t("import.noProjects") : undefined}
        control={
          <SettingsSelect
            ariaLabel={t("import.projectLabel")}
            value={view.projectId}
            disabled={busy}
            placeholder={t("import.projectPlaceholder")}
            onValueChange={controller.setProject}
            options={projects.map((entry) => ({ value: entry.id, label: entry.name }))}
          />
        }
      />
      <SettingsRow
        title={t("import.continue")}
        description={t("import.continueDescription")}
        status={view.continuationStatus ?? undefined}
        control={
          <>
            <SettingsSelect
              ariaLabel={t("import.providerLabel")}
              width="sm"
              value={activeProvider?.instanceId ?? ""}
              disabled={busy || !providers.length}
              placeholder={t("import.providerPlaceholder")}
              onValueChange={controller.setInstance}
              options={providers.map((entry) => ({
                value: entry.instanceId,
                label: entry.displayName || entry.driver,
              }))}
            />
            <SettingsSelect
              ariaLabel={t("import.modelLabel")}
              value={activeModel?.slug ?? ""}
              disabled={busy || !activeModel}
              placeholder={t("import.modelPlaceholder")}
              onValueChange={controller.setModel}
              options={(activeProvider?.models ?? []).map((choice) => ({
                value: choice.slug,
                label: choice.name,
              }))}
            />
          </>
        }
      />
      <SettingsBlock className="flex items-center justify-end gap-3">
        {view.selectedCount > 0 ? (
          <span className="text-xs text-muted-foreground">
            {t("import.selected", { count: view.importableCount })}
          </span>
        ) : null}
        <Button size="sm" disabled={!view.canRun} onClick={() => void controller.run()}>
          {busy ? t("import.working") : t("import.run")}
        </Button>
      </SettingsBlock>
    </div>
  );
}
