import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import { message, startThreadHost } from "../../../test/support/threadHost.ts";
import { composerFeature } from "./feature.ts";

let host: ReturnType<typeof startThreadHost>;

beforeEach(() => {
  host = startThreadHost(undefined, { features: (core) => [composerFeature(core)] });
  host.sync({
    messages: [
      message("reply", "assistant", "Done", {
        attachments: [
          {
            type: "file",
            id: "page",
            name: "report.html",
            mimeType: "text/html",
            sizeBytes: 11,
            htmlRender: { title: "Report", height: 300 },
          },
        ],
      }),
    ],
  });
});
afterEach(() => {
  host.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function confirm(text: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  const said = (await host.run("pageSaid", {
    messageId: "reply",
    attachmentId: "page",
    pageId: "view",
    message: JSON.stringify({
      jsonrpc: "2.0",
      id: "m1",
      method: "ui/message",
      params: { role: "user", content: [{ type: "text", text }] },
    }),
    tapped: true,
    width: null,
  })) as { value: { ask: { id: string } } };
  vi.setSystemTime(Date.now() + 1500);
  return host.run("answerPage", { pageId: "view", askId: said.value.ask.id, send: true });
}
const waiting = () =>
  Object.values(host.core.composer.services.queueStore.getState().queuesByThreadKey).flat();

it("queues a page's confirmed text alone, beside what is being written", async () => {
  // Away, so it waits on the phone where it can be looked at.
  host.goOffline();
  expect(await confirm("Option B")).toMatchObject({ value: { problem: null } });
  await eventually(() => expect(waiting()).toHaveLength(1));
  expect(waiting()[0]).toMatchObject({
    composer: { text: "Option B", attachments: [] },
    // The chat's own: the outbox refuses a message without them.
    settings: {
      modelSelection: { instanceId: "codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
    },
  });
});

it("queues nothing for a machine this phone may only watch", async () => {
  host.setConnected(true, "client");
  expect(await confirm("Option B")).toMatchObject({
    value: { problem: "This chat takes no messages right now." },
  });
  expect(waiting()).toEqual([]);
});
