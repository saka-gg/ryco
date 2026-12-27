import {
  DEFAULT_HUB_APP_ACCESS,
  HUB_APP_NAME_MAX_CHARS,
  type HubAppAccess,
  type HubAppNode,
} from "@ryco/contracts/hub-apps";
import { TriangleAlertIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { createHubAppToken } from "../../../hostedHub/hubApps";
import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { CopyField } from "./CopyField";
import { HubAppAccessEditor } from "./HubAppAccessEditor";
import { HubAppAccountField } from "./HubAppAccount";
import { PendingLabel } from "./HubAppDeviceStatus";
import { hubAppAccessIssue } from "./hubAppAccess.logic";
import { hubAppTokenConfig } from "./hubAppSetup.logic";

const EXPIRY_OPTIONS: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
  { value: "never", label: "Until I disconnect it" },
];

/**
 * An access token for an app that cannot sign in. The token is in this dialog's
 * state and nowhere else: it goes away with the dialog, and no one can read it
 * again.
 */
export function HubAppTokenDialog({
  mcpUrl,
  nodes,
  accountLabels,
  open,
  onOpenChange,
}: {
  readonly mcpUrl: string;
  readonly nodes: ReadonlyArray<HubAppNode>;
  /** This Hub keeps account labels. */
  readonly accountLabels: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const formId = useId();
  const [name, setName] = useState("");
  const [account, setAccount] = useState("");
  const [expiry, setExpiry] = useState("90");
  const [access, setAccess] = useState<HubAppAccess>(DEFAULT_HUB_APP_ACCESS);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const issue = hubAppAccessIssue(access);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending || issue !== null || name.trim() === "") return;
    setPending(true);
    setError(null);
    const result = await createHubAppToken({
      name: name.trim(),
      ...(account.trim() === "" ? {} : { accountLabel: account.trim() }),
      access,
      expiresInDays: expiry === "never" ? null : Number(expiry),
    });
    setPending(false);
    if (result.ok) setToken(result.value.token);
    else setError(result.message);
  };

  return (
    <Dialog
      open={open}
      // The token is shown once: only Done closes it, never a stray click or Escape.
      disablePointerDismissal={pending || token !== null}
      onOpenChange={(next, details) => {
        if (!next && pending) return;
        if (!next && token !== null && details.reason === "escape-key") return;
        onOpenChange(next);
      }}
    >
      <DialogPopup className="max-w-xl" showCloseButton={token === null && !pending}>
        {token === null ? (
          <>
            <DialogHeader>
              <DialogTitle>Create an access token</DialogTitle>
              <DialogDescription>
                For an app that cannot sign in. Whoever has the token can do what you allow here.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <form id={formId} className="space-y-7" onSubmit={(event) => void submit(event)}>
                <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
                  <div>
                    <Label htmlFor={`${formId}-name`}>Name</Label>
                    <Input
                      id={`${formId}-name`}
                      className="mt-1.5"
                      required
                      maxLength={HUB_APP_NAME_MAX_CHARS}
                      placeholder="Home automation"
                      autoComplete="off"
                      value={name}
                      onChange={(event) => setName(event.currentTarget.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor={`${formId}-expiry`}>Works for</Label>
                    <Select
                      items={EXPIRY_OPTIONS}
                      value={expiry}
                      onValueChange={(next) => setExpiry(next ?? "90")}
                    >
                      <SelectTrigger id={`${formId}-expiry`} className="mt-1.5 w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        {EXPIRY_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                  {accountLabels ? (
                    <div className="sm:col-span-2">
                      <HubAppAccountField
                        id={`${formId}-account`}
                        appName={name.trim() || "this app"}
                        value={account}
                        hint="Which account or machine uses it, to tell tokens apart. Only you see it."
                        disabled={pending}
                        onChange={setAccount}
                      />
                    </div>
                  ) : null}
                </div>
                <HubAppAccessEditor
                  access={access}
                  nodes={nodes}
                  disabled={pending}
                  onChange={setAccess}
                />
              </form>
            </DialogPanel>
            <DialogFooter className="items-center">
              <p role="status" className="mr-auto text-destructive-foreground text-xs empty:hidden">
                {error ?? issue}
              </p>
              <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                form={formId}
                disabled={pending || issue !== null || name.trim() === ""}
                aria-label={pending ? "Creating the token" : undefined}
              >
                <PendingLabel pending={pending}>Create token</PendingLabel>
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Copy your access token</DialogTitle>
              <DialogDescription>
                This is the only time it is shown. Keep it like a password.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel className="space-y-5">
              <CopyField label="Access token" value={token} size="lg" />
              <Alert variant="warning" role="status">
                <TriangleAlertIcon aria-hidden />
                <AlertDescription>
                  Anyone with this token can reach your devices within the access you chose. If it
                  leaks, disconnect it on this page.
                </AlertDescription>
              </Alert>
              <div>
                <p className="font-medium text-sm">Configuration</p>
                <p className="mt-0.5 text-muted-foreground text-xs">
                  For apps that read an mcpServers file. Others take the address and the header.
                </p>
                <CopyField
                  label="Configuration"
                  value={hubAppTokenConfig(mcpUrl, token)}
                  multiline
                  className="mt-2"
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
