import type {
  HostedStatusTone,
  HostedTone,
} from "@ryco/mobile-core/features/hub/model/hostedAuthModel";

import type { StatusTone } from "../../components/StatusPill";

const PILLS: Record<HostedTone, Omit<StatusTone, "label">> = {
  success: {
    pillClassName: "bg-success-bg border border-success-border",
    textClassName: "text-success",
  },
  warning: {
    pillClassName: "bg-warning-bg border border-warning-border",
    textClassName: "text-warning",
  },
  info: {
    pillClassName: "bg-accent-bg border border-accent-border",
    textClassName: "text-accent-strong",
  },
  danger: {
    pillClassName: "bg-danger border border-danger-border",
    textClassName: "text-danger-foreground",
  },
  neutral: { pillClassName: "bg-subtle", textClassName: "text-foreground-muted" },
};

/** A hosted status as this app's pill draws it; the core decides its word and tone. */
export function hostedStatusPill({ label, tone }: HostedStatusTone): StatusTone {
  return { label, ...PILLS[tone] };
}
