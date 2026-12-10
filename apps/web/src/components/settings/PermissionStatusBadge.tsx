import { settingsComputerUseMessages } from "@ryco/client-runtime/i18n/messages/settingsComputerUse";
import { CheckCircle2Icon, CircleHelpIcon, XCircleIcon } from "lucide-react";

import { useTranslation } from "../../i18n";
import { Badge } from "../ui/badge";

export type PermissionTone = "success" | "error" | "neutral";

export type PermissionStatusLabel =
  | "granted"
  | "restricted"
  | "notGranted"
  | "notRequired"
  | "checkFailed"
  | "notChecked";

export function permissionStatusPresentation(
  status: string | undefined,
  checked: boolean,
): { readonly labelId: PermissionStatusLabel; readonly tone: PermissionTone } {
  if (status === "granted") return { labelId: "granted", tone: "success" };
  if (status === "restricted") return { labelId: "restricted", tone: "error" };
  // macOS has not asked yet ("not-determined"): to the user that is still not granted.
  if (status === "denied" || status === "not-determined")
    return { labelId: "notGranted", tone: "error" };
  if (status === "not_required") return { labelId: "notRequired", tone: "neutral" };
  return { labelId: checked ? "checkFailed" : "notChecked", tone: "neutral" };
}

/** One look for an operating-system permission grant, wherever settings shows one. */
export function PermissionStatusBadge({
  status,
  checked = true,
}: {
  status: string | undefined;
  checked?: boolean;
}) {
  const t = useTranslation(settingsComputerUseMessages);
  const { labelId, tone } = permissionStatusPresentation(status, checked);
  const Icon =
    tone === "success" ? CheckCircle2Icon : tone === "error" ? XCircleIcon : CircleHelpIcon;
  return (
    <Badge
      size="sm"
      data-permission-status={status ?? "unknown"}
      data-tone={tone}
      variant={tone === "success" ? "success" : tone === "error" ? "error" : "secondary"}
    >
      <Icon aria-hidden />
      {t(`permission.status.${labelId}`)}
    </Badge>
  );
}
