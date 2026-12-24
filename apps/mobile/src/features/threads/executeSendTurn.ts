import {
  executeSendTurn as execute,
  type ExecuteSendTurnInput as Input,
} from "@ryco/mobile-core/features/composer/delivery/executeSendTurn";

import { newCommandId, newMessageId } from "../../lib/ids";

export type ExecuteSendTurnInput = Omit<Input, "newCommandId" | "newMessageId">;

export const executeSendTurn = (input: ExecuteSendTurnInput) =>
  execute({ ...input, newCommandId, newMessageId });
