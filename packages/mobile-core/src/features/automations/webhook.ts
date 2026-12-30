// How an automation's webhook is called. The machine answers with the secret beside everything
// else; it is taken out here, before anything is kept, and read again for the tap that wants it.
import {
  hookCloudRow,
  hookDirectUrl,
  hookOutcomeRefused,
  hookOutcomeWords,
  hookViaWords,
  maskedSecret,
} from "@ryco/client-runtime/state/automations/webhook";
import type { AutomationHookView, EnvironmentApi } from "@ryco/contracts";
import { AgentControlAutomationId } from "@ryco/contracts/agent-control";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import { toMs } from "@ryco/shared/automationSchedule";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell, derived, subscribeAll } from "../../bridge/source.ts";
import { readEnvironmentMutationReady } from "../../connection/environmentMutationReady.ts";
import type { PhoneCore } from "../../runtime.ts";
import { nodeConnected } from "../settings/model/nodeSettingsTargets.ts";
import type { automationsContract } from "./contract.ts";
import type { AutomationReference, AutomationsData, AutomationsSnapshot } from "./data.ts";
import { oneFullStop, readAutomationWords } from "./words.ts";

type WebhookTopic = (typeof automationsContract)["topics"]["webhook"];
type WebhookValue = TopicValue<WebhookTopic>;
type Hook = NonNullable<NonNullable<EnvironmentApi["automationCentre"]>["hook"]>;
type Shown = Omit<AutomationHookView, "secret">;

interface Read {
  /** Without the secret. */
  readonly view: Shown | null;
  readonly failure: string | null;
  readonly isRegenerating: boolean;
}

const NOTHING_READ: Read = { view: null, failure: null, isRegenerating: false };

/** Every secret shows as the same dots: its length is nobody's business. */
const MASK = maskedSecret("");

/** The machine's or the core's own sentence for why something about a webhook did not work. */
export class WebhookError extends Error {}

const withoutSecret = ({ secret: _secret, ...shown }: AutomationHookView): Shown => shown;

export function createWebhooks(core: PhoneCore, data: AutomationsData) {
  const { apiOf, sharingMode } = core.settings;
  const reads = createCell<ReadonlyMap<string, Read>>(new Map());
  const asked = new Map<string, number>();
  /** The webhooks on screen. */
  const open = new Set<AutomationReference>();

  const keyOf = (reference: AutomationReference) =>
    JSON.stringify([reference.environmentId, reference.projectId, reference.automationId]);
  const readOf = (key: string) => reads.read().get(key) ?? NOTHING_READ;
  const write = (key: string, next: Partial<Read>) =>
    reads.write(new Map([...reads.read(), [key, { ...readOf(key), ...next }]]));

  async function call(
    reference: AutomationReference,
    action: Parameters<Hook>[0]["action"],
  ): Promise<AutomationHookView> {
    const { t, own } = readAutomationWords();
    const environmentId = EnvironmentId.make(reference.environmentId);
    const { reason } = data.access(data.read(), environmentId);
    if (reason !== null) throw new WebhookError(reason);
    const hook = apiOf(environmentId)?.automationCentre?.hook;
    if (hook === undefined) throw new WebhookError(t("webhook.noHooks"));
    if (action === "regenerate" && !readEnvironmentMutationReady(environmentId))
      throw new WebhookError(own("reason.connect"));
    const fallback = t(action === "read" ? "webhook.readFailed" : "webhook.regenerateFailed");
    try {
      return await hook({
        projectId: ProjectId.make(reference.projectId),
        automationId: AgentControlAutomationId.make(reference.automationId),
        action,
      });
    } catch (cause) {
      throw new WebhookError((cause instanceof Error && cause.message) || fallback);
    }
  }

  async function read(reference: AutomationReference): Promise<void> {
    const key = keyOf(reference);
    const turn = (asked.get(key) ?? 0) + 1;
    asked.set(key, turn);
    try {
      const view = withoutSecret(await call(reference, "read"));
      if (asked.get(key) === turn) write(key, { view, failure: null });
    } catch (error) {
      if (asked.get(key) === turn)
        write(key, { failure: error instanceof WebhookError ? error.message : String(error) });
    }
  }

  const isBlocked = () => sharingMode.privacy().active;

  function topic(reference: AutomationReference): TopicSource<WebhookTopic> {
    const key = keyOf(reference);
    const environmentId = EnvironmentId.make(reference.environmentId);

    /** Moves when the webhook may have: the automation changed, ran, or its machine came back. */
    function currentKey(): string | null {
      const snapshot = data.read();
      const node = snapshot.nodes.find((each) => each.environmentId === environmentId);
      const row = data.find(snapshot, reference)?.row;
      if (node === undefined || !nodeConnected(node) || !row?.automation) return null;
      const lastRun = row.runs[0]?.run;
      return JSON.stringify([
        row.automation.revision,
        lastRun?.runId ?? null,
        lastRun?.updatedAt ?? null,
      ]);
    }

    const build = derived(
      ({
        hook,
        blocked,
        origin,
        ...snapshot
      }: AutomationsSnapshot & {
        readonly hook: Read;
        readonly blocked: boolean;
        readonly origin: string | null;
      }): WebhookValue => {
        const { t, own, time } = snapshot.words;
        const node = snapshot.nodes.find((each) => each.environmentId === environmentId);
        const row = data.find(snapshot, reference)?.row;
        const isWaiting = row !== undefined && row.automation === null;
        const isAway = node === undefined || !nodeConnected(node);
        const { view, failure } = hook;
        const { editable } = data.access(snapshot, environmentId);
        const shown = (view_: Shown): NonNullable<WebhookValue["state"]["webhook"]> => {
          const cloud = hookCloudRow(view_, t);
          const direct = hookDirectUrl(origin, view_.directPath, t);
          const { lastRequest } = view_;
          return {
            note: t("editor.webhookNote"),
            addresses: [
              ...(cloud === null
                ? []
                : [
                    {
                      id: "cloud",
                      label: t("webhook.cloudUrl"),
                      value: cloud.url,
                      copy: cloud.url,
                      copyLabel: t("webhook.copyCloudUrl"),
                      note: cloud.note,
                    },
                  ]),
              {
                id: "direct",
                label: t("webhook.directUrl"),
                value: direct.display,
                copy: direct.url,
                copyLabel: t("webhook.copyDirectUrl"),
                note: direct.hint,
              },
            ],
            secret: {
              label: t("webhook.secret"),
              masked: MASK,
              hidden: t("webhook.hidden"),
              show: t("webhook.show"),
              showLabel: t("webhook.showSecret"),
              hide: t("webhook.hide"),
              hideLabel: t("webhook.hideSecret"),
              copy: t("webhook.copy"),
              copyLabel: t("webhook.copySecret"),
              blocked: blocked ? own("webhook.blocked") : null,
              regenerate: t(
                hook.isRegenerating ? "webhook.regenerating" : "webhook.regenerateSecret",
              ),
              isRegenerating: hook.isRegenerating || !editable,
              question: {
                title: own("webhook.regenerateTitle"),
                message: own("webhook.regenerateMessage"),
                confirm: t("webhook.regenerateSecret"),
                keep: t("webhook.keepIt"),
              },
            },
            lastRequest: {
              label: t("webhook.lastRequest"),
              value:
                lastRequest === null
                  ? t("webhook.noneYet")
                  : [
                      time.when(toMs(lastRequest.at), snapshot.nowMs),
                      hookViaWords(lastRequest.via, t),
                      hookOutcomeWords(lastRequest.outcome, t),
                    ].join(" · "),
              isRefused: lastRequest !== null && hookOutcomeRefused(lastRequest.outcome),
            },
          };
        };
        return {
          state: {
            title: t("webhook.heading"),
            notice: isWaiting
              ? oneFullStop(t("detail.webhookPending"))
              : view !== null
                ? null
                : isAway
                  ? own("webhook.away")
                  : failure === null
                    ? t("webhook.reading")
                    : null,
            failure:
              isWaiting || isAway || failure === null
                ? null
                : { text: failure, retry: t("webhook.tryAgain") },
            webhook: isWaiting || view === null ? null : shown(view),
          },
          lists: {},
        };
      },
    );

    return {
      read: () =>
        build({
          ...data.read(),
          hook: readOf(key),
          blocked: isBlocked(),
          origin: core.registry.catalog.get(environmentId)?.httpBaseUrl ?? null,
        }),
      subscribe: (listener) => {
        let known: string | null = null;
        const sync = () => {
          const next = currentKey();
          if (next === known) return;
          known = next;
          if (next !== null) void read(reference);
        };
        const stop = subscribeAll([data.subscribe, sharingMode.subscribe, reads.subscribe], () => {
          sync();
          listener();
        });
        // Its own entry: one webhook may be on screen twice.
        const entry = { ...reference };
        open.add(entry);
        sync();
        return () => {
          open.delete(entry);
          stop();
        };
      },
    };
  }

  return {
    topic,
    read,
    /** A call that was refused changes nothing else of an automation. */
    async refresh(): Promise<void> {
      await Promise.all([...open].map(read));
    },
    /** For the hand that asked; nothing of it stays here. */
    async secret(reference: AutomationReference, use: "show" | "copy"): Promise<string> {
      const refuseWhileShared = () => {
        if (use === "show" && isBlocked())
          throw new WebhookError(readAutomationWords().own("webhook.blocked"));
      };
      refuseWhileShared();
      const { secret } = await call(reference, "read");
      // Sharing may have begun while the machine answered.
      refuseWhileShared();
      return secret;
    },
    async regenerate(reference: AutomationReference): Promise<void> {
      const key = keyOf(reference);
      if (readOf(key).isRegenerating) return;
      write(key, { isRegenerating: true });
      // An answer to an earlier read says less than this one.
      asked.set(key, (asked.get(key) ?? 0) + 1);
      try {
        write(key, { view: withoutSecret(await call(reference, "regenerate")), failure: null });
      } catch (error) {
        void read(reference);
        throw error;
      } finally {
        write(key, { isRegenerating: false });
      }
    },
  };
}
