import type { HubAppConnection } from "@ryco/contracts/hub-apps";
import { AppWindowIcon, KeyRoundIcon, TerminalIcon } from "lucide-react";
import type { ComponentType } from "react";

import { cn } from "~/lib/utils";
import { ClaudeAI, CursorIcon, OpenAI } from "../../Icons";

type HubAppBrand = "claude" | "chatgpt" | "cursor" | "vscode";

/** VS Code's silhouette: its full mark is made of filters, too much for this size. */
function VisualStudioCodeMark({ className }: { readonly className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 100 100" className={className}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M70.912 99.317a6.223 6.223 0 0 0 4.96-.19l20.589-9.907A6.25 6.25 0 0 0 100 83.587V16.413a6.25 6.25 0 0 0-3.54-5.632L75.874.874a6.226 6.226 0 0 0-7.104 1.21L29.355 38.04 12.187 25.01a4.162 4.162 0 0 0-5.318.236l-5.506 5.009a4.168 4.168 0 0 0-.004 6.162L16.247 50 1.36 63.583a4.168 4.168 0 0 0 .004 6.162l5.506 5.01a4.162 4.162 0 0 0 5.318.236l17.168-13.032L68.77 97.917a6.217 6.217 0 0 0 2.143 1.4ZM75.015 27.3 45.11 50l29.906 22.701V27.3Z"
      />
    </svg>
  );
}

/** Each brand's mark in its own colour, and the tint of it a tile is filled with. */
const BRANDS: Readonly<
  Record<
    HubAppBrand,
    {
      readonly Mark: ComponentType<{ className?: string }>;
      readonly color: string;
      readonly tile: string;
    }
  >
> = {
  claude: { Mark: ClaudeAI, color: "fill-[#d97757]", tile: "bg-[#d97757]/14" },
  chatgpt: {
    Mark: OpenAI,
    color: "fill-[#10a37f] dark:fill-[#19c39c]",
    tile: "bg-[#10a37f]/14",
  },
  // Cursor's own colours are near black and near white.
  cursor: { Mark: CursorIcon, color: "fill-[#26251e] dark:fill-[#edecec]", tile: "bg-muted" },
  vscode: {
    Mark: VisualStudioCodeMark,
    color: "fill-[#007acc] dark:fill-[#1f9cf0]",
    tile: "bg-[#1f9cf0]/14",
  },
};

const SIZES = {
  sm: { tile: "size-7 rounded-md", mark: "size-3.5" },
  md: { tile: "size-9 rounded-lg", mark: "size-4.5" },
  lg: { tile: "size-14 rounded-2xl", mark: "size-7" },
} as const;

type HubAppMarkKind = "app" | "token" | "terminal";

/**
 * An app's mark: the brand's own shape and colour. An app the Hub does not
 * recognize gets a neutral glyph in the text colour, never a brand its
 * self-chosen name suggests.
 */
export function HubAppMark({
  brand,
  kind = "app",
  className,
}: {
  readonly brand: HubAppBrand | null;
  readonly kind?: HubAppMarkKind;
  readonly className?: string;
}) {
  if (brand) {
    const { Mark, color } = BRANDS[brand];
    return <Mark aria-hidden className={cn(className, color)} />;
  }
  const Glyph =
    kind === "token" ? KeyRoundIcon : kind === "terminal" ? TerminalIcon : AppWindowIcon;
  return <Glyph aria-hidden className={className} />;
}

/** The mark on a small tile. */
export function HubAppIcon({
  brand,
  kind = "app",
  size = "md",
  className,
}: {
  readonly brand: HubAppBrand | null;
  readonly kind?: HubAppMarkKind;
  readonly size?: keyof typeof SIZES;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center text-foreground",
        brand ? BRANDS[brand].tile : "bg-muted",
        SIZES[size].tile,
        className,
      )}
    >
      <HubAppMark brand={brand} kind={kind} className={SIZES[size].mark} />
    </span>
  );
}

export function HubAppConnectionIcon({
  connection,
  size,
}: {
  readonly connection: Pick<HubAppConnection, "client" | "kind">;
  readonly size?: keyof typeof SIZES;
}) {
  return (
    <HubAppIcon
      brand={connection.client?.brand ?? null}
      kind={connection.kind === "token" ? "token" : "app"}
      {...(size ? { size } : {})}
    />
  );
}
