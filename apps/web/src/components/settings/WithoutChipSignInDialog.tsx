import { settingsWindowsMessages } from "@ryco/client-runtime/i18n/messages/settingsWindows";

import { useTranslation } from "../../i18n";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

/**
 * Asked once, on the way to signing in on a PC without a security chip: whether
 * Windows may keep the account's keys instead (docs/desktop-hub.md).
 */
export function WithoutChipSignInDialog({
  open,
  onOpenChange,
  onContinue,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onContinue: () => void;
}) {
  const t = useTranslation(settingsWindowsMessages);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("withoutChip.title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("withoutChip.body")}</AlertDialogDescription>
          <p className="text-sm text-muted-foreground">{t("withoutChip.tip")}</p>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            {t("withoutChip.cancel")}
          </AlertDialogClose>
          <Button
            onClick={() => {
              onOpenChange(false);
              onContinue();
            }}
          >
            {t("withoutChip.continue")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
