import { ArrowUpRightIcon, KeyRoundIcon } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../../ui/button";
import { rovingTargetIndex } from "../../ui/sliding-tabs";
import { HubPanel } from "../shell/HubPage";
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
  const setups = hubAppSetups(mcpUrl);
  const [selectedId, setSelectedId] = useState<HubAppAssistant>("claude");
  const selected = setups.find((setup) => setup.id === selectedId) ?? setups[0]!;
  const idPrefix = useId();
  const tablistRef = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const index = setups.findIndex((setup) => setup.id === selected.id);
    const target = rovingTargetIndex(event.key, index, setups.length);
    const next = target === null ? undefined : setups[target];
    if (!next) return;
    event.preventDefault();
    setSelectedId(next.id);
    tablistRef.current?.querySelector<HTMLElement>(`[data-assistant="${next.id}"]`)?.focus();
  };

  return (
    <section>
      <h2 className="mb-3 font-medium text-base">Connect an app</h2>
      <HubPanel>
        <p className="mt-1 max-w-prose text-muted-foreground text-sm leading-relaxed">
          Add this address to an assistant once. It reaches every device you allow.
        </p>
        <CopyField label="Address" value={mcpUrl} size="lg" className="mt-4" />

        <div
          ref={tablistRef}
          role="tablist"
          aria-label="Assistant"
          onKeyDown={onKeyDown}
          className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4"
        >
          {setups.map((setup) => {
            const active = setup.id === selected.id;
            return (
              <button
                key={setup.id}
                type="button"
                role="tab"
                id={`${idPrefix}-tab-${setup.id}`}
                aria-selected={active}
                aria-controls={active ? `${idPrefix}-panel` : undefined}
                tabIndex={active ? 0 : -1}
                data-assistant={setup.id}
                onClick={() => setSelectedId(setup.id)}
                className={cn(
                  "flex min-h-10 min-w-0 items-center gap-2 rounded-xl border px-3 py-2 text-left font-medium text-sm leading-tight outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring phone:min-h-11",
                  active
                    ? "border-foreground/25 bg-accent/60 text-foreground"
                    : "border-border/60 text-muted-foreground hover:bg-accent/30 hover:text-foreground",
                )}
              >
                <HubAppMark brand={setup.brand} kind={setup.icon} className="size-4 shrink-0" />
                {setup.name}
              </button>
            );
          })}
        </div>

        <div
          key={selected.id}
          role="tabpanel"
          id={`${idPrefix}-panel`}
          aria-labelledby={`${idPrefix}-tab-${selected.id}`}
          className="settings-subsections-enter mt-6"
        >
          <SetupSteps setup={selected} onCreateToken={onCreateToken} />
        </div>
      </HubPanel>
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
  return (
    <>
      <ol className="space-y-4">
        {setup.steps.map((step, index) => (
          <li key={step.text} className="flex gap-3">
            <span
              aria-hidden
              className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full border border-border font-medium text-[11px] text-muted-foreground tabular-nums"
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
                  <KeyRoundIcon aria-hidden /> Create access token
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
