import { i18n } from "@ryco/client-runtime/i18n";

/** A reading speed, "1.5×", written as the person's language writes numbers. */
export const rateLabel = (rate: number) =>
  `${new Intl.NumberFormat(i18n.getSnapshot().selection.locale).format(rate)}×`;
