import type { KVService } from "@ryco/client-runtime/platform";
import { parseScopedThreadKey } from "@ryco/client-runtime/scoped";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { createCell } from "../../../bridge/source.ts";
import { registerEnvironmentDevicePurge } from "../../../persistence/environmentDevicePurge.ts";
import {
  chatKeyOf,
  isFoundGroupId,
  withGroupChoice,
  type HomeGroup,
  type HomeGroupChoice,
} from "./homeGroupModel.ts";

const STORAGE_KEY = "ryco.home.groupChoices.v1";
/** One for each chat of a group; the ones made last stay. */
const MAX_SAVED = 500;

const SavedChoices = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      open: Schema.Boolean,
      done: Schema.Boolean,
      showsAll: Schema.Boolean,
    }),
  ),
);
const decode = Schema.decodeUnknownOption(SavedChoices);
const encode = Schema.encodeSync(SavedChoices);

/**
 * The work groups opened or closed on this phone, by the id of their row, kept for the next start.
 * A search's own are not kept, nor any of a group with a temporary chat: its choice names the chat
 * and says whether it had finished.
 */
export function createGroupChoices(kv: KVService) {
  const choices = createCell<ReadonlyMap<string, HomeGroupChoice>>(new Map());
  /** Of a group that has a temporary chat now, or had one when the choice was made. */
  const unsaved = new Set<string>();
  let write = Promise.resolve();

  const save = () => {
    const kept = [...choices.read()]
      .filter(([id]) => !isFoundGroupId(id) && !unsaved.has(id))
      .slice(-MAX_SAVED)
      .map(([id, choice]) => ({ id, ...choice }));
    // One after the other: an earlier one that lands later would bring back what was forgotten.
    write = write
      .then(() =>
        kept.length === 0 ? kv.removeItem(STORAGE_KEY) : kv.setItem(STORAGE_KEY, encode(kept)),
      )
      .catch(() => {
        // An unsaved choice is lost on restart, nothing else.
      });
    return write;
  };

  const read = kv
    .getItem(STORAGE_KEY)
    .catch(() => null)
    .then((stored) => {
      const saved = Option.getOrElse(decode(stored), () => []);
      if (saved.length === 0) return;
      // One made meanwhile is the newer one.
      const made = choices.read();
      choices.write(
        new Map([
          ...saved
            .filter(({ id }) => !made.has(id))
            .map(({ id, ...choice }) => [id, choice] as const),
          ...made,
        ]),
      );
    });

  const forget = async (isForgotten: (id: string) => boolean) => {
    await read;
    const known = [...choices.read()];
    const kept = known.filter(([id]) => !isForgotten(id));
    if (kept.length === known.length) return;
    choices.write(new Map(kept));
    await save();
  };

  return {
    read: choices.read,
    subscribe: choices.subscribe,
    /** Resolves once the saved ones are read. */
    ready: read,
    choose: (rowId: string, group: HomeGroup, choice: Omit<HomeGroupChoice, "done">) => {
      const before = choices.read();
      const next = withGroupChoice(before, rowId, group, choice);
      const hasTemporary = group.chats.some(({ row }) => row.temporary === true);
      for (const [id, made] of next) {
        if (before.get(id) === made) continue;
        if (hasTemporary) unsaved.add(id);
        else unsaved.delete(id);
      }
      choices.write(next);
      void read.then(save);
    },
    /** Another search lists its groups closed again. */
    forgetFound: () => {
      const known = [...choices.read()];
      const kept = known.filter(([id]) => !isFoundGroupId(id));
      if (kept.length < known.length) choices.write(new Map(kept));
    },
    /** From here on a machine's saved content takes the choices for its chats with it. */
    start: () =>
      registerEnvironmentDevicePurge((environmentId) =>
        forget((id) => parseScopedThreadKey(chatKeyOf(id))?.environmentId === environmentId),
      ),
  };
}

export type GroupChoices = ReturnType<typeof createGroupChoices>;
