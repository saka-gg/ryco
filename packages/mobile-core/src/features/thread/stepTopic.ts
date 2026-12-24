import { appAtomRegistry } from "@ryco/client-runtime/rpc";
import {
  isActivityPayloadOutdated,
  resolveActivityChangedFiles,
  resolveActivityPayloadOutputView,
} from "@ryco/client-runtime/state/session";

import type { TopicSource } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import type { threadContract } from "./contract.ts";
import { buildThreadTimelineRows, type ActivityRow } from "./model/threadActivityFold.ts";
import { createThreadTimelineBuilder } from "./model/threadTimelineModel.ts";
import { createThreadReader, type ThreadReader } from "./reader.ts";
import type { ThreadServices } from "./services.ts";

type StepTopic = (typeof threadContract)["topics"]["step"];

const NOTES = {
  loading: "Loading full output…",
  failed: "Couldn't load the full output.",
  tooLong: "Output is too large to show in full.",
} as const;

function createStepLookup(reader: ThreadReader, stepId: string) {
  const buildTimeline = createThreadTimelineBuilder();
  let last: { readonly entries: unknown; readonly step: ActivityRow | null } | null = null;
  return (): ActivityRow | null => {
    const { thread, runningTurnId } = reader.read();
    const entries = buildTimeline(thread)?.timeline ?? [];
    if (last?.entries === entries) return last.step;
    const step =
      buildThreadTimelineRows({ entries, runningTurnId, expandedFoldIds: new Set(), now: "" })
        .flatMap((row) => (row.kind === "activity-fold" ? row.rows : []))
        .find((row) => row.id === stepId) ?? null;
    last = { entries, step };
    return step;
  };
}

function payloadInput(reader: ThreadReader, step: ActivityRow | null) {
  return {
    environmentId: reader.environmentId,
    threadId: reader.threadId,
    activityId: step?.outputPreviewActivityId ?? null,
    payloadBytes: step?.outputPreviewBytes ?? null,
  };
}

/** One opened step; its whole output is read only while it is open. */
export function stepTopic(
  services: ThreadServices,
  params: StepTopic["params"]["Type"],
): TopicSource<StepTopic> {
  const reader = createThreadReader(services, params);
  const readStep = createStepLookup(reader, params.stepId);
  const query = services.stepPayloads;

  return {
    read: () => {
      const step = readStep();
      const key = query.keyOf(payloadInput(reader, step));
      const full = resolveActivityPayloadOutputView(key, query.getSnapshot(key));
      const failed = full.status === "error";
      return {
        state: {
          output: full.output ?? step?.output ?? null,
          files: step ? resolveActivityChangedFiles(step.changedFiles, full) : [],
          loading: full.status === "loading",
          note:
            full.status === "loading"
              ? NOTES.loading
              : failed
                ? NOTES.failed
                : full.truncated
                  ? NOTES.tooLong
                  : null,
          canRetry: failed,
        },
        lists: {},
      };
    },
    subscribe: (onChange) => {
      let key: string | null = null;
      let stopWatching = () => {};
      // A step can turn into a preview of itself (and its payload grow) while it is open.
      const follow = () => {
        const input = payloadInput(reader, readStep());
        const next = query.keyOf(input);
        if (next !== key) {
          stopWatching();
          key = next;
          stopWatching =
            next === null
              ? () => {}
              : subscribeAll(
                  [
                    () => query.watch(input),
                    (listener) => appAtomRegistry.subscribe(query.getAtom(next), listener),
                  ],
                  onChange,
                );
        } else if (isActivityPayloadOutdated(query.getSnapshot(key), input.payloadBytes)) {
          query.refresh(key);
        }
      };
      follow();
      const stop = reader.subscribe(() => {
        follow();
        onChange();
      });
      return () => {
        stop();
        stopWatching();
      };
    },
  };
}

export function retryStep(
  services: ThreadServices,
  { stepId, ...params }: StepTopic["params"]["Type"],
): void {
  const reader = createThreadReader(services, params);
  const step = createStepLookup(reader, stepId)();
  services.stepPayloads.refresh(services.stepPayloads.keyOf(payloadInput(reader, step)));
}
