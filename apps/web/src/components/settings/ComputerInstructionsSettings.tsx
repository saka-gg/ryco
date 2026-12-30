import { settingsComputerUseMessages } from "@ryco/client-runtime/i18n/messages/settingsComputerUse";
import type { ComputerInstructionsSettings as Instructions } from "@ryco/contracts/settings";
import {
  DEFAULT_COMPUTER_INSTRUCTIONS,
  type ComputerInstructionsVariant,
} from "@ryco/shared/computerInstructions";
import { useEffect, useState } from "react";

import { useLocalComputerEnvironmentId } from "../../computerUse/localComputer";
import { readEnvironmentApi } from "../../environmentApi";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow } from "./settingsLayout";
import { errorMessage } from "~/lib/errorMessage";

const VARIANTS = ["cua", "guarded"] as const satisfies readonly ComputerInstructionsVariant[];

function InstructionsEditor(props: {
  readonly variant: ComputerInstructionsVariant;
  readonly saved: string;
  readonly busy: boolean;
  readonly onSave: (text: string) => void;
}) {
  const t = useTranslation(settingsComputerUseMessages);
  const builtIn = DEFAULT_COMPUTER_INSTRUCTIONS[props.variant];
  const current = props.saved || builtIn;
  const [draft, setDraft] = useState(current);
  useEffect(() => setDraft(current), [current]);
  const label = t(`beta.instructions.${props.variant}`);
  const text = draft.trim();
  return (
    <div className="mt-3 grid gap-2">
      <span className="font-medium">{label}</span>
      <Textarea
        aria-label={label}
        className="text-xs"
        maxLength={20_000}
        disabled={props.busy}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={props.busy || text === current}
          aria-label={t("beta.instructions.saveLabel", { name: label })}
          // The built-in text is stored as "not customized", so it follows Ryco's updates.
          onClick={() => props.onSave(text === builtIn ? "" : text)}
        >
          {t("beta.instructions.save")}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={props.busy || (props.saved === "" && draft === builtIn)}
          aria-label={t("beta.instructions.resetLabel", { name: label })}
          onClick={() => {
            setDraft(builtIn);
            if (props.saved) props.onSave("");
          }}
        >
          {t("beta.instructions.reset")}
        </Button>
      </div>
    </div>
  );
}

/** What Ryco adds to the system prompt of Computer Use sessions on this Mac: edit it, or send none. */
export function ComputerInstructionsSettings() {
  const t = useTranslation(settingsComputerUseMessages);
  const environmentId = useLocalComputerEnvironmentId();
  const [value, setValue] = useState<Instructions | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const api = environmentId ? readEnvironmentApi(environmentId)?.server : undefined;
    let mounted = true;
    void api
      ?.getSettings()
      .then((settings) => {
        if (mounted) setValue(settings.computerInstructions ?? null);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, [environmentId]);
  if (!value) return null;
  const save = (patch: Partial<Instructions>) => {
    const api = environmentId ? readEnvironmentApi(environmentId)?.server : undefined;
    if (!api) {
      setError(t("beta.serverNotConnected"));
      return;
    }
    setBusy(true);
    setError(null);
    void api
      .updateSettings({ computerInstructions: patch })
      .then((settings) => setValue(settings.computerInstructions))
      .catch((cause: unknown) => setError(errorMessage(cause, t("beta.instructions.saveFailed"))))
      .finally(() => setBusy(false));
  };
  return (
    <SettingsRow
      title={t("beta.instructions.title")}
      description={t(value.enabled ? "beta.instructions.on" : "beta.instructions.off")}
      control={
        <Switch
          aria-label={t("beta.instructions.title")}
          disabled={busy}
          checked={value.enabled}
          onCheckedChange={(enabled) => save({ enabled: Boolean(enabled) })}
        />
      }
    >
      {value.enabled ? (
        <details className="rounded-md border px-3 py-2 text-xs">
          <summary className="cursor-pointer font-medium">{t("beta.instructions.edit")}</summary>
          {VARIANTS.map((variant) => (
            <InstructionsEditor
              key={variant}
              variant={variant}
              saved={value[variant]}
              busy={busy}
              onSave={(text) => save({ [variant]: text })}
            />
          ))}
        </details>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </SettingsRow>
  );
}
