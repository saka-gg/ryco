import { createMessageQueueStore } from "@ryco/client-runtime/state/message-queue";
import type { SideChatApi } from "@ryco/client-runtime/state/side-chat";
import { CommandId, MessageId, type EnvironmentId } from "@ryco/contracts/base-schemas";

import { createEnvironmentApis } from "../../connection/environmentApis.ts";
import type { PhoneConnectionRegistry } from "../../connection/environmentActions.ts";
import type { PhoneHub } from "../../hostedHub/phoneHub.ts";
import type { PreferencesStore } from "../../preferences/preferences.ts";
import type { CorePlatform } from "../../runtime.ts";
import { homeEnvironmentsSource } from "../chats/homeEnvironments.ts";
import { isTemporaryChat } from "../chats/temporaryChats.ts";
import type { PhoneSettings } from "../settings/phoneSettings.ts";
import { createThreadSessionActions } from "../thread/model/sessionActions.ts";
import { createFollowUpQueue } from "./delivery/followUpQueue.ts";
import { createThreadOutbox } from "./delivery/threadOutbox.ts";
import { createThreadOutboxDrain } from "./delivery/threadOutboxDrain.ts";
import { createThreadSessionPrewarm } from "./delivery/threadSessionPrewarm.ts";
import { createLocalArrivals } from "./localArrivals.ts";
import {
  claudeCacheReviewQuestion,
  createQuestions,
  stopBackgroundWorkQuestion,
} from "./questions.ts";
import { createSessions } from "./sessions.ts";
import { createSideDrafts } from "./sideDrafts.ts";
import { createUnstartedChats } from "./unstartedChats.ts";
import { createUploads } from "./uploads.ts";

export interface ComposerDeps {
  readonly platform: CorePlatform;
  readonly registry: PhoneConnectionRegistry;
  readonly hub: PhoneHub;
  /** The core's one store of them. */
  readonly preferences: PreferencesStore;
  readonly settings: Pick<PhoneSettings, "sharingMode">;
}

/** The services every part of the composer works with, made once per core. */
export function createComposerContext({
  platform,
  registry,
  hub,
  preferences,
  settings,
}: ComposerDeps) {
  const { kv, randomUUID: newId, attachmentFiles: files } = platform;
  const newCommandId = () => CommandId.make(newId());
  const { supervisor } = registry.driver;

  const isClaudeResumeReviewEnabled = () => preferences.isClaudeResumeReviewEnabled();
  const questions = createQuestions(newId);
  const claudeCacheReview = claudeCacheReviewQuestion(questions, () =>
    preferences.updatePreferences({ claudeResumeReview: false }),
  );
  const confirmStopBackgroundWork = stopBackgroundWorkQuestion(questions);

  const apis = createEnvironmentApis(supervisor);
  const queueStore = createMessageQueueStore();
  const outbox = createThreadOutbox({
    kv,
    queueStore,
    isTemporary: isTemporaryChat,
  });
  const followUps = createFollowUpQueue({
    kv,
    ensureEnvironmentApi: apis.ensure,
    newCommandId,
    isClaudeResumeReviewEnabled,
    enqueue: outbox.enqueueThreadOutboxMessage,
  });
  const drain = createThreadOutboxDrain({
    outbox,
    followUps,
    ensureEnvironmentApi: apis.ensure,
    readConnection: apis.readConnection,
    retainThreadDetail: (ref) =>
      supervisor.retainThreadDetailSubscription(ref.environmentId, ref.threadId),
    newCommandId,
    isClaudeResumeReviewEnabled,
    claudeCacheReview,
    confirmStopBackgroundWork,
  });

  return {
    newId,
    newCommandId,
    newMessageId: () => MessageId.make(newId()),
    preferences,
    questions,
    claudeCacheReview,
    confirmStopBackgroundWork,
    isClaudeResumeReviewEnabled,
    apis,
    arrivals: createLocalArrivals(),
    registry,
    queueStore,
    outbox,
    followUps,
    drain,
    sessions: createSessions(),
    sideDrafts: createSideDrafts(),
    /** Side questions are no part of the machine API the other commands go through. */
    readSideQuestions: (environmentId: EnvironmentId): SideChatApi | null =>
      supervisor.read(environmentId)?.client.textGeneration ?? null,
    sharingMode: settings.sharingMode,
    unstartedChats: createUnstartedChats(),
    actions: createThreadSessionActions({ newCommandId, newId }),
    prewarm: createThreadSessionPrewarm({ readEnvironmentApi: apis.read }),
    files,
    uploads: createUploads({ registry, files }),
    environments: homeEnvironmentsSource({ platform, registry, hub }),
  };
}
