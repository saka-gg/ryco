import { CheckIcon } from "lucide-react";
import { useDiffLayout, type DiffRenderMode } from "../../hooks/useDiffLayout";
import { cn } from "../../lib/utils";
import { SettingsSection } from "./settingsLayout";
import { settingsSourceControlMessages } from "@ryco/client-runtime/i18n/messages/settingsSourceControl";
import { useTranslation } from "../../i18n";

const LAYOUTS = ["stacked", "split"] as const satisfies readonly DiffRenderMode[];

/* oxlint-disable ryco/no-untranslated-text -- a code sample, not prose */
const SAMPLE = {
  file: "greeting.ts",
  comment: "// Greeting",
  before: 'hello("world");',
  after: 'hello("Ryco");',
} as const;
/* oxlint-enable ryco/no-untranslated-text */

function CodeLine({
  number,
  kind,
  children,
}: {
  number: number;
  kind?: "added" | "removed";
  children: string;
}) {
  return (
    <div
      className="flex whitespace-pre leading-6"
      style={
        kind
          ? {
              backgroundColor: `color-mix(in srgb, var(--background) 92%, var(--${kind === "added" ? "success" : "destructive"}))`,
            }
          : undefined
      }
    >
      <span className="w-7 shrink-0 select-none text-center text-muted-foreground/60">
        {number}
      </span>
      <span
        className="w-4 shrink-0"
        style={{ color: kind === "added" ? "var(--success)" : "var(--destructive)" }}
      >
        {kind === "added" ? "+" : kind === "removed" ? "−" : " "}
      </span>
      <span>{children}</span>
    </div>
  );
}

function DiffPreview({ layout }: { layout: DiffRenderMode }) {
  return (
    <div
      aria-hidden="true"
      className="overflow-hidden rounded-lg border border-border bg-background text-left font-mono text-[10px] text-foreground"
    >
      <div className="flex justify-between border-b border-border bg-muted/30 px-3 py-2">
        <span>{SAMPLE.file}</span>
        <span>
          <span className="text-success">+1</span> <span className="text-destructive">−1</span>
        </span>
      </div>
      <div
        className={cn(
          "min-h-32 py-3",
          layout === "split" && "grid grid-cols-2 divide-x divide-border",
        )}
      >
        {layout === "split" ? (
          <>
            <div className="overflow-hidden">
              <CodeLine number={1}>{SAMPLE.comment}</CodeLine>
              <CodeLine number={2} kind="removed">
                {SAMPLE.before}
              </CodeLine>
              <CodeLine number={3}>{""}</CodeLine>
            </div>
            <div className="overflow-hidden">
              <CodeLine number={1}>{SAMPLE.comment}</CodeLine>
              <CodeLine number={2} kind="added">
                {SAMPLE.after}
              </CodeLine>
              <CodeLine number={3}>{""}</CodeLine>
            </div>
          </>
        ) : (
          <div>
            <CodeLine number={1}>{SAMPLE.comment}</CodeLine>
            <CodeLine number={2} kind="removed">
              {SAMPLE.before}
            </CodeLine>
            <CodeLine number={2} kind="added">
              {SAMPLE.after}
            </CodeLine>
            <CodeLine number={3}>{""}</CodeLine>
          </div>
        )}
      </div>
    </div>
  );
}

export function DiffAppearanceSettings() {
  const t = useTranslation(settingsSourceControlMessages);
  const [layout, setLayout] = useDiffLayout();
  return (
    <SettingsSection title={t("diffStyle.title")} description={t("diffStyle.description")} bare>
      <div role="group" aria-label={t("diffStyle.title")} className="grid gap-3 lg:grid-cols-2">
        {LAYOUTS.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={layout === value}
            aria-label={t("diffStyle.optionLabel", {
              style: t(`diffStyle.option.${value}.label`),
            })}
            onClick={() => setLayout(value)}
            className={cn(
              "min-w-0 rounded-[min(var(--radius-xl),0.875rem)] border bg-card p-3 text-left outline-none transition-[border-color,box-shadow,background-color] duration-(--app-motion-duration-chip) focus-visible:ring-2 focus-visible:ring-ring",
              layout === value
                ? "border-primary/70 shadow-[0_0_0_1px_var(--color-primary)]"
                : "border-border/70 hover:border-foreground/20 hover:bg-muted/30",
            )}
          >
            <DiffPreview layout={value} />
            <span className="mt-3 flex items-center justify-between text-[13px] font-medium text-foreground">
              {t(`diffStyle.option.${value}.label`)}
              {layout === value && <CheckIcon aria-hidden="true" className="size-4" />}
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">
              {t(`diffStyle.option.${value}.description`)}
            </span>
          </button>
        ))}
      </div>
    </SettingsSection>
  );
}
