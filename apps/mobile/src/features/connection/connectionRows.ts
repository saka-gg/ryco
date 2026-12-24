import {
  deriveConnectionRows as derivePhoneConnectionRows,
  type ConnectionRow as PhoneConnectionRow,
} from "@ryco/mobile-core/features/connection/model/connectionRows";

import type { StatusTone } from "../../components/StatusPill";
import { resolveConnectionTone } from "./connectionTone";

export {
  connectionRowStatusDetail,
  savedEnvironmentUiState,
} from "@ryco/mobile-core/features/connection/model/connectionRows";

/** A shared connection row with this app's pill classes. */
export interface ConnectionRow extends Omit<PhoneConnectionRow, "displayState"> {
  readonly tone: StatusTone;
}

export function deriveConnectionRows(
  input: Parameters<typeof derivePhoneConnectionRows>[0],
): ReadonlyArray<ConnectionRow> {
  return derivePhoneConnectionRows(input).map(({ displayState, ...row }) => ({
    ...row,
    tone: resolveConnectionTone(displayState),
  }));
}
