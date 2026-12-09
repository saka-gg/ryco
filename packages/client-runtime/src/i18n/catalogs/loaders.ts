/**
 * How each translated locale's bundle loads: one dynamic import per locale, so a reader of the
 * source language downloads no translations and a reader of another downloads only theirs.
 * Typed over every translated locale, so adding one to `SUPPORTED_LOCALES` fails typecheck until
 * its bundle exists.
 */
import type { LocaleBundleLoaders } from "../runtime.ts";

export const LOCALE_BUNDLE_LOADERS: LocaleBundleLoaders = {
  de: () => import("./de/index.ts").then((module) => module.default),
};
