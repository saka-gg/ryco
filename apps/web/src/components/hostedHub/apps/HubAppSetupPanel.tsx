import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { ArrowUpRightIcon, KeyRoundIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "~/lib/utils";
import { useTranslation } from "../../../i18n";
import { Button } from "../../ui/button";
import { SlidingTabs, slidingTabId, slidingTabPanelId } from "../../ui/sliding-tabs";
import { HUB_SURFACE_CLASS_NAME, HubSectionHeading } from "../shell/HubSection";
import { CopyField } from "./CopyField";
import { HubAppMark } from "./HubAppIcon";
import { hubAppSetups, type HubAppAssistant, type HubAppSetup } from "./hubAppSetup.logic";

/**
 * How to connect an app: the one address, and the shortest steps for each
 * assistant. The address leads because it is all any of them needs.
 */
export function HubAppSetupPanel({
  mcpUrl,
  onCreateToken,
}: {
  readonly mcpUrl: string;
  readonly onCreateToken: () => void;
}) {
  const t = useTranslation(hubAppsMessages);
  const setups = hubAppSetups(t, mcpUrl);
  const [selectedId, setSelectedId] = useState<HubAppAssistant>("claude");
  const selected = setups.find((setup) => setup.id === selectedId) ?? setups[0]!;
  const idPrefix = useId();

  return (
    <section>
      <HubSectionHeading title={t("setup.title")} />
      <div className={cn(HUB_SURFACE_CLASS_NAME, "p-4")}>
        <p className="max-w-prose text-muted-foreground text-sm leading-relaxed">
          {t("setup.description")}
        </p>
        <CopyField label={t("copy.address")} value={mcpUrl} size="lg" className="mt-3" />

        <SlidingTabs<HubAppAssistant>
          aria-label={t("setup.assistants")}
          idPrefix={idPrefix}
          activeId={selected.id}
          onSelect={setSelectedId}
          className="mt-3 grid grid-cols-2 gap-1 sm:grid-cols-4"
          tabClassName="min-h-9 min-w-0 justify-start px-3.5 text-left font-medium text-sm leading-tight whitespace-normal hover:bg-accent/30 aria-selected:hover:bg-transparent phone:min-h-11"
          tabs={setups.map((setup) => ({
            id: setup.id,
            hasPanel: setup.id === selected.id,
            label: (
              <span className="flex items-center gap-2">
                <HubAppMark brand={setup.brand} kind={setup.icon} className="size-4 shrink-0" />
                {setup.name}
              </span>
            ),
          }))}
        />

        <div
          key={selected.id}
          role="tabpanel"
          id={slidingTabPanelId(idPrefix, selected.id)}
          aria-labelledby={slidingTabId(idPrefix, selected.id)}
          className="settings-subsections-enter mt-3 border-border/60 border-t pt-4"
        >
          <SetupSteps setup={selected} onCreateToken={onCreateToken} />
        </div>
      </div>
    </section>
  );
}

function SetupSteps({
  setup,
  onCreateToken,
}: {
  readonly setup: HubAppSetup;
  readonly onCreateToken: () => void;
}) {
  const t = useTranslation(hubAppsMessages);
  return (
    <>
      <ol className="space-y-4">
        {setup.steps.map((step, index) => (
          <li key={step.text} className="flex gap-3">
            <span
              aria-hidden
              className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-[11px] text-muted-foreground tabular-nums"
            >
              {index + 1}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm leading-relaxed">{step.text}</p>
              {step.copy ? (
                <CopyField label={step.copy.label} value={step.copy.value} className="mt-2" />
              ) : null}
              {index === 0 && setup.link ? (
                <Button
                  className="mt-3"
                  render={
                    <a
                      href={setup.link.href}
                      {...(setup.link.newTab ? { target: "_blank", rel: "noreferrer" } : {})}
                    />
                  }
                >
                  {setup.link.label}
                  <ArrowUpRightIcon aria-hidden />
                </Button>
              ) : null}
              {index === 0 && setup.id === "token" ? (
                <Button className="mt-3" onClick={onCreateToken}>
                  <KeyRoundIcon aria-hidden /> {t("setup.createToken")}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
      {setup.note ? (
        <p className="mt-4 pl-8 text-muted-foreground text-xs leading-relaxed">{setup.note}</p>
      ) : null}
    </>
  );
}
