import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { CheckIcon, CopyIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { useTranslation } from "../../../i18n";
import { Button } from "../../ui/button";

/**
 * A value to copy: the text itself, selectable, and one button that says when
 * it has it. The whole field is not a button, so the text can be read and
 * selected like any other.
 */
export function CopyField({
  label,
  value,
  size = "md",
  multilineName,
  className,
}: {
  /** The button's name, which says what the value is: "Copy address". */
  readonly label: string;
  readonly value: string;
  readonly size?: "md" | "lg";
  /** For a value of several lines, whose field scrolls: what the field is called. */
  readonly multilineName?: string;
  readonly className?: string;
}) {
  const t = useTranslation(hubAppsMessages);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const multiline = multilineName !== undefined;
  return (
    <div
      className={cn(
        "@container flex min-w-0 gap-2 rounded-xl bg-muted/70 pr-1.5",
        multiline ? "items-start py-1.5" : "items-center",
        size === "lg" ? "min-h-11 pl-3.5" : "min-h-9 pl-3",
        className,
      )}
    >
      <code
        className={cn(
          "min-w-0 flex-1 rounded-sm font-mono outline-none focus-visible:ring-2 focus-visible:ring-ring",
          multiline
            ? "overflow-x-auto whitespace-pre py-1.5 [scrollbar-width:none]"
            : "whitespace-pre-wrap py-1.5 [overflow-wrap:anywhere]",
          size === "lg" ? "text-sm" : "text-xs leading-relaxed",
        )}
        // A wide block scrolls inside its field, so the field takes the keyboard too.
        {...(multiline ? { tabIndex: 0, role: "region", "aria-label": multilineName } : {})}
      >
        {value}
      </code>
      <Button
        size={size === "lg" ? "sm" : "xs"}
        variant="ghost"
        aria-label={isCopied ? t("copy.copied") : label}
        onClick={() => copyToClipboard(value, undefined)}
      >
        {isCopied ? (
          <CheckIcon aria-hidden className="hub-pop text-success" />
        ) : (
          <CopyIcon aria-hidden />
        )}
        {/* A narrow field keeps its room for the value; the mark says enough. */}
        <span className="@max-sm:hidden">{t(isCopied ? "copy.copied" : "copy.copy")}</span>
      </Button>
    </div>
  );
}
