import { HUB_APP_ACCOUNT_LABEL_MAX_CHARS, type HubAppConnection } from "@ryco/contracts/hub-apps";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { RedactedSensitiveText } from "../../settings/RedactedSensitiveText";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";

/** An account label, hidden until asked for, like an account email anywhere in Ryco. */
export function HubAppAccountLabel({
  label,
  appName,
  className,
}: {
  readonly label: string;
  /** Whose account, for the button's name: a page shows several. */
  readonly appName: string;
  readonly className?: string;
}) {
  return (
    <RedactedSensitiveText
      value={label}
      ariaLabel={`Show the account of ${appName}`}
      revealedAriaLabel={`${label}. Hide the account of ${appName}`}
      revealTooltip="Show account"
      hideTooltip="Hide account"
      className={cn(
        "max-w-full truncate rounded-sm font-sans text-xs leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    />
  );
}

/**
 * Whose account a connection is, on one line: the person's label, or the short
 * code of the id the assistant sent. Nothing where neither is known. It stands
 * above a row that is one large button.
 */
export function HubAppAccountIdentity({
  connection,
  className,
}: {
  readonly connection: Pick<HubAppConnection, "account" | "name">;
  readonly className?: string;
}) {
  const { label = null, reference = null } = connection.account ?? {};
  if (label !== null) {
    return (
      <span className={cn("relative z-10 inline-flex min-w-0 max-w-full", className)}>
        <HubAppAccountLabel label={label} appName={connection.name} />
      </span>
    );
  }
  if (reference === null) return null;
  return (
    <span className={cn("truncate text-muted-foreground text-xs tabular-nums", className)}>
      Account ID {reference}
    </span>
  );
}

/**
 * The account, to give or change. A saved label stays hidden here too, until
 * the person changes it; an empty field takes it away.
 */
export function HubAppAccountField({
  id,
  title = "Account",
  appName,
  saved = null,
  value,
  hint,
  disabled = false,
  onChange,
}: {
  readonly id: string;
  /** Says whose account where the page also names the person's own. */
  readonly title?: string;
  readonly appName: string;
  readonly saved?: string | null;
  readonly value: string;
  readonly hint: string;
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
}) {
  const [editing, setEditing] = useState(saved === null);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusInputRef = useRef(false);
  useEffect(() => {
    if (!editing || !focusInputRef.current) return;
    focusInputRef.current = false;
    inputRef.current?.select();
  }, [editing]);

  return (
    <div className="min-w-0">
      {editing || saved === null ? (
        <>
          <Label htmlFor={id} className="flex gap-1.5">
            {title} <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            ref={inputRef}
            id={id}
            className="mt-1.5"
            value={value}
            maxLength={HUB_APP_ACCOUNT_LABEL_MAX_CHARS}
            placeholder="name@example.com"
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            aria-describedby={`${id}-hint`}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        </>
      ) : (
        <div role="group" aria-labelledby={`${id}-title`}>
          <Label render={<p />} id={`${id}-title`} className="flex">
            {title}
          </Label>
          <div className="mt-1.5 flex h-9 items-center justify-between gap-2 rounded-lg bg-muted/70 pr-1 pl-3 sm:h-8">
            <HubAppAccountLabel label={saved} appName={appName} className="text-sm" />
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled}
              aria-label="Change the account"
              onClick={() => {
                focusInputRef.current = true;
                setEditing(true);
              }}
            >
              Change
            </Button>
          </div>
        </div>
      )}
      <p id={`${id}-hint`} className="mt-1.5 text-muted-foreground text-xs leading-relaxed">
        {hint}
      </p>
    </div>
  );
}

/** The code of the id the assistant sent, and what it does and does not say. */
export function HubAppAccountReference({ reference }: { readonly reference: string }) {
  return (
    <p className="text-muted-foreground text-xs leading-relaxed">
      <span className="text-foreground">
        Account ID <span className="font-medium tabular-nums">{reference}</span>
      </span>{" "}
      is always the same account. It never says whose.
    </p>
  );
}
