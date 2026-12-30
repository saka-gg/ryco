import { definitionWithEnabled } from "@ryco/client-runtime/state/agentControl";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { automationsContract } from "./contract.ts";
import { createAutomationsData, type AutomationReference } from "./data.ts";
import { createDetailTopic } from "./detail.ts";
import { createEditors } from "./editor.ts";
import { createListTopic, createSectionTopic, switchOf } from "./list.ts";
import type { ScheduleActionResult } from "./runtime.ts";
import { createWebhooks, WebhookError } from "./webhook.ts";

export function automationsFeature(core: PhoneCore): Feature {
  const data = createAutomationsData(core);
  const editors = createEditors(core, data);
  const webhooks = createWebhooks(core, data);
  const { commands } = automationsContract;

  type Refusing = "setOn" | "decide" | "cancel" | "retryRun";
  const refuse = (command: Refusing, message: string) =>
    failureOf(commands[command])("refused", message);

  function answer(command: Refusing, result: ScheduleActionResult) {
    if (!result.ok) throw refuse(command, result.error);
    return {};
  }

  async function aboutWebhook<Value>(
    command: "webhookSecret" | "regenerateWebhookSecret",
    work: () => Promise<Value>,
  ): Promise<Value> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof WebhookError)
        throw failureOf(commands[command])("refused", error.message);
      throw error;
    }
  }

  /** The automation as it is now, for someone who may change it. */
  function require(command: Refusing, reference: AutomationReference) {
    const snapshot = data.read();
    const { own } = snapshot.words;
    const { reason } = data.access(snapshot, reference.environmentId);
    if (reason !== null) throw refuse(command, reason);
    const found = data.find(snapshot, reference);
    if (found === null) throw refuse(command, own("error.enable"));
    return { ...found, own, projectId: found.row.projectId };
  }

  return implementFeature(automationsContract, {
    topics: {
      list: (params) => createListTopic(core, data, params),
      section: (params) => createSectionTopic(data, params),
      detail: (reference) => createDetailTopic(data, reference),
      webhook: (reference) => webhooks.topic(reference),
      editor: (params) => editors.topic(params),
    },
    commands: {
      refresh: async () => {
        await Promise.all([data.refresh(), webhooks.refresh()]);
        return {};
      },
      setOn: async ({ reference, isOn }) => {
        const { row, key, own, projectId } = require("setOn", reference);
        const { automation, proposal } = row;
        if (automation === null) throw refuse("setOn", own("error.enable"));
        if (switchOf(row, undefined, true).isOn === isOn) return {};
        if (proposal !== null) {
          // Back to where it was: the change that waits is taken back.
          if (proposal.kind !== "pause" && proposal.kind !== "resume")
            throw refuse("setOn", own("reason.decide"));
          return answer(
            "setOn",
            await data.whileWanted(key, isOn, () => data.decide(reference, proposal.id, false)),
          );
        }
        return answer(
          "setOn",
          await data.whileWanted(key, isOn, async () => {
            const result = await data.send(reference.environmentId, {
              kind: "save",
              projectId,
              automationId: automation.automationId,
              expectedRevision: automation.revision,
              definition: definitionWithEnabled(automation, isOn, Date.now()),
            });
            if (result.ok) {
              // The switch stays where it was put until the machine's own word is here.
              await data.settled(() => {
                const now = data.find(data.read(), reference)?.row;
                return !now || now.proposal !== null || now.automation?.definition.enabled === isOn;
              });
            } else {
              // It may have refused because it has another one than this phone.
              void data.refresh();
            }
            return result;
          }),
        );
      },
      decide: async ({ reference, proposalId, isApproved }) => {
        const { row, own } = require("decide", reference);
        const id = [row.dueRun?.proposalId, row.proposal?.id].find((each) => each === proposalId);
        if (!id) throw refuse("decide", own("error.gone"));
        return answer("decide", await data.decide(reference, id, isApproved));
      },
      dismiss: ({ proposalId }) => {
        data.dismiss([proposalId]);
        return {};
      },
      dismissMissed: ({ proposalIds }) => {
        data.dismiss(proposalIds);
        return {};
      },
      readWebhook: async ({ reference }) => {
        await webhooks.read(reference);
        return {};
      },
      webhookSecret: ({ reference, use }) =>
        aboutWebhook("webhookSecret", async () => ({
          secret: await webhooks.secret(reference, use),
        })),
      regenerateWebhookSecret: ({ reference }) =>
        aboutWebhook("regenerateWebhookSecret", async () => {
          await webhooks.regenerate(reference);
          return {};
        }),
      cancel: async ({ reference }) => {
        const { row, own, projectId } = require("cancel", reference);
        if (row.automation === null || row.proposal !== null)
          throw refuse("cancel", own("reason.decide"));
        return answer(
          "cancel",
          await data.send(reference.environmentId, {
            kind: "cancel",
            projectId,
            automationId: row.automation.automationId,
            expectedRevision: row.automation.revision,
          }),
        );
      },
      retryRun: async ({ reference, runId }) => {
        const { row, own, projectId } = require("retryRun", reference);
        const entry = row.runs.find((each) => each.run.runId === runId);
        if (entry === undefined) throw refuse("retryRun", own("error.gone"));
        return answer(
          "retryRun",
          await data.send(reference.environmentId, {
            kind: "retry",
            projectId,
            runId: entry.run.runId,
          }),
        );
      },
      openedRun: async ({ reference, runId }) => {
        const found = data.find(data.read(), reference);
        const entry = found?.row.runs.find((each) => each.run.runId === runId);
        // Not worth a word when it fails: the dot stays.
        if (entry?.unread) {
          await data.send(reference.environmentId, {
            kind: "read",
            projectId: entry.run.projectId,
            runId: entry.run.runId,
            expectedUpdatedAt: entry.run.updatedAt,
            unread: false,
          });
        }
        return {};
      },
      edit: ({ formId, edit }) => {
        editors.edit(formId, edit);
        return {};
      },
      save: ({ formId }) => editors.save(formId),
    },
  });
}
