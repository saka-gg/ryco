import { readEnvironmentServerConfig } from "@ryco/client-runtime/rpc";
import { parseScopedThreadKey } from "@ryco/client-runtime/scoped";
import { i18n } from "@ryco/client-runtime/i18n";
import { mobileProjectToolsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectTools";
import type { ScopedThreadRef } from "@ryco/contracts";

import { createCell } from "../../bridge/source.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { CopyNodes } from "../projectCopy/copies.ts";
import { createThreadMoves } from "./moves.ts";

/** The chat to show now, because a move opened it or gave it back. */
export interface MoveArrival {
  /** Counts them: the same chat can come twice. */
  readonly count: number;
  readonly chat: ScopedThreadRef | null;
  /** Shown only from here; null from the move's own screen. */
  readonly from: ScopedThreadRef | null;
}

/** The moves of this phone's chats to other machines, over its connections and stores. */
export function createPhoneMoves({
  platform,
  registry,
  composer,
  threadPins,
  copyNodes,
}: Pick<PhoneCore, "composer" | "platform" | "registry" | "threadPins"> & {
  readonly copyNodes: CopyNodes;
}) {
  const { apis, arrivals, questions } = composer.services;
  const { supervisor } = registry.driver;
  const arrival = createCell<MoveArrival>({ count: 0, chat: null, from: null });
  const show = (chat: ScopedThreadRef, from: ScopedThreadRef | null) =>
    arrival.write({ count: arrival.read().count + 1, chat, from });
  const translator = () => i18n.translator(i18n.getSnapshot(), mobileProjectToolsMessages);
  const say = (title: string, message: string) =>
    questions.ask({
      title,
      message,
      choices: [{ id: "ok", label: translator()("move.ok"), role: "cancel" }],
    });

  const moves = createThreadMoves({
    readApi: apis.read,
    readClient: (environmentId) => supervisor.read(environmentId)?.client ?? null,
    readConnection: apis.readConnection,
    capability: (environmentId, method) =>
      readNodeMethodCapability(apis.readConnection(environmentId), environmentId, method),
    readConfig: (environmentId) => readEnvironmentServerConfig(environmentId) ?? null,
    nodes: () => copyNodes.catalog.read().nodes,
    isPairedDirectly: (environmentId) => registry.catalog.get(environmentId) !== undefined,
    createIo: copyNodes.createIo,
    newId: platform.randomUUID,
    pins: threadPins,
    moveDraft: (from, to) => {
      const [source, target] = [parseScopedThreadKey(from), parseScopedThreadKey(to)];
      if (source && target) composer.moveDraft(source, target);
    },
    beginArrival: arrivals.begin,
    // Whoever left the move's screen is doing something else: they are asked when it is done.
    openThread: (moved, original) => {
      if (!moves.isViewed(original)) return false;
      show(moved, null);
      return true;
    },
    ended: (end) => {
      const t = translator();
      if (end.kind === "moved") {
        const title = t("move.moved", { machine: end.targetLabel });
        const notes = end.notes.join("\n\n");
        if (end.opened) {
          if (notes !== "") void say(title, notes);
          return;
        }
        void questions
          .ask({
            title,
            message: notes === "" ? t("move.movedDetail") : notes,
            choices: [
              { id: "open", label: t("move.open"), role: "default" },
              { id: "later", label: t("move.later"), role: "cancel" },
            ],
          })
          .then((choice) => {
            if (choice === "open") show(end.movedRef, null);
          });
        return;
      }
      if (end.kind === "failed" && end.viewed) return;
      if (end.kind === "returned" && end.opened) show(end.threadRef, end.movedRef);
      void say(end.kind === "failed" ? t("move.failed") : end.title, end.message);
    },
  });
  return { ...moves, arrival };
}

export type PhoneMoves = ReturnType<typeof createPhoneMoves>;
