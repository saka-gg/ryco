import {
  resolveComposerFieldMetrics,
  type ComposerFieldDesign,
  type ComposerFieldMetrics,
} from "@ryco/mobile-core/features/settings/model/appearancePreferences";
import { useScaledTextRole } from "./useScaledTextRole";

/** A composer field's text style and height bounds at the current base font size. */
export function useComposerFieldMetrics(design: ComposerFieldDesign): ComposerFieldMetrics {
  // The body role's size is the base font size itself.
  return resolveComposerFieldMetrics(design, useScaledTextRole("body").fontSize);
}
