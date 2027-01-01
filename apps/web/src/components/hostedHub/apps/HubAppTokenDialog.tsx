import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import {
  DEFAULT_HUB_APP_ACCESS,
  HUB_APP_NAME_MAX_CHARS,
  type HubAppAccess,
  type HubAppNode,
} from "@ryco/contracts/hub-apps";
import { TriangleAlertIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { createHubAppToken } from "../../../hostedHub/hubApps";
import { useTranslation } from "../../../i18n";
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

/** In days. */
const EXPIRIES = ["30", "90", "365", "never"] as const;
type Expiry = (typeof EXPIRIES)[number];
const DEFAULT_EXPIRY: Expiry = "90";

/**
 * An access token for an app that cannot sign in. The token is in this dialog's
 * state and nowhere else: it goes away with the dialog, and no one can read it
 * again.
 */
export function HubAppTokenDialog({
  mcpUrl,
  nodes,
  laterPermissions,
  accountLabels,
  open,
  onOpenChange,
}: {
  readonly mcpUrl: string;
  readonly nodes: ReadonlyArray<HubAppNode>;
  readonly laterPermissions: ReadonlyArray<string> | undefined;
  /** This Hub keeps account labels. */
  readonly accountLabels: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslation(hubAppsMessages);
  const formId = useId();
  const expiries = EXPIRIES.map((value) => ({ value, label: t(`token.worksFor.${value}`) }));
  const [name, setName] = useState("");
  const [account, setAccount] = useState("");
  const [expiry, setExpiry] = useState<Expiry>(DEFAULT_EXPIRY);
  const [access, setAccess] = useState<HubAppAccess>(DEFAULT_HUB_APP_ACCESS);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const issue = hubAppAccessIssue(t, access);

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
    else setError(t(`change.${result.failure}`));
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
              <DialogTitle>{t("token.title")}</DialogTitle>
              <DialogDescription>{t("token.description")}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <form id={formId} className="space-y-7" onSubmit={(event) => void submit(event)}>
                <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
                  <div>
                    <Label htmlFor={`${formId}-name`}>{t("common.name")}</Label>
                    <Input
                      id={`${formId}-name`}
                      className="mt-1.5"
                      required
                      maxLength={HUB_APP_NAME_MAX_CHARS}
                      placeholder={t("token.namePlaceholder")}
                      autoComplete="off"
                      value={name}
                      onChange={(event) => setName(event.currentTarget.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor={`${formId}-expiry`}>{t("token.worksFor")}</Label>
                    <Select
                      items={expiries}
                      value={expiry}
                      onValueChange={(next) => setExpiry(next ?? DEFAULT_EXPIRY)}
                    >
                      <SelectTrigger id={`${formId}-expiry`} className="mt-1.5 w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectPopup>
                        {expiries.map((option) => (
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
                        appName={name.trim() || t("token.thisApp")}
                        value={account}
                        hint={t("token.accountHint")}
                        disabled={pending}
                        onChange={setAccount}
                      />
                    </div>
                  ) : null}
                </div>
                <HubAppAccessEditor
                  access={access}
                  nodes={nodes}
                  laterPermissions={laterPermissions}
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
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                form={formId}
                disabled={pending || issue !== null || name.trim() === ""}
                aria-label={pending ? t("token.creating") : undefined}
              >
                <PendingLabel pending={pending}>{t("token.create")}</PendingLabel>
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("token.copyTitle")}</DialogTitle>
              <DialogDescription>{t("token.copyDescription")}</DialogDescription>
            </DialogHeader>
            <DialogPanel className="space-y-5">
              <CopyField label={t("copy.token")} value={token} size="lg" />
              <Alert variant="warning" role="status">
                <TriangleAlertIcon aria-hidden />
                <AlertDescription>{t("token.warning")}</AlertDescription>
              </Alert>
              <div>
                <p className="font-medium text-sm">{t("token.configuration")}</p>
                <p className="mt-0.5 text-muted-foreground text-xs">
                  {t("token.configurationDescription")}
                </p>
                <CopyField
                  label={t("copy.configuration")}
                  value={hubAppTokenConfig(mcpUrl, token)}
                  multilineName={t("token.configuration")}
                  className="mt-2"
                />
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>{t("token.done")}</Button>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
