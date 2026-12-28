import { hubNearbyMessages } from "@ryco/client-runtime/i18n/messages/hubNearby";
import { CheckIcon, CopyIcon } from "lucide-react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";

/** One shell command with a copy button; the text is selectable either way. */
export function HubCommandLine({ command }: { readonly command: string }) {
  const t = useTranslation(hubNearbyMessages);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border bg-background py-1.5 pr-1.5 pl-3">
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs">
        <span aria-hidden className="select-none text-muted-foreground">
          ${" "}
        </span>
        {command}
      </code>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={t("setup.copyCommand", { command })}
        onClick={() => copyToClipboard(command, undefined)}
      >
        {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      </Button>
    </div>
  );
}
