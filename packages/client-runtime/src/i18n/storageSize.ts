import type { settingsDataMessages } from "./catalogs/en/settingsData.ts";
import type { LocaleFormatters } from "./format.ts";
import type { Translator } from "./index.ts";

type SizeStatus = "complete" | "bounded" | "unknown";

const SIZE_UNITS = ["B", "KiB", "MiB", "GiB", "TiB"] as const;

/** A size a machine measured, as `formatStorageSize` words it, in the reader's language. */
export function storageSizeText(
  bytes: number | null,
  status: SizeStatus,
  t: Translator<typeof settingsDataMessages.source>,
  formatters: LocaleFormatters,
): string {
  if (bytes === null || status === "unknown") return t("storage.sizeUnavailable");
  const unit = Math.min(Math.floor(Math.log2(Math.max(1, bytes)) / 10), SIZE_UNITS.length - 1);
  const digits = unit === 0 ? 0 : 1;
  const amount = formatters.number(bytes / 1024 ** unit, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const value = `${amount} ${SIZE_UNITS[unit]}`;
  return status === "bounded" ? t("storage.sizeAtLeast", { size: value }) : value;
}
