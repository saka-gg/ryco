import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import type { IssueChange, SourceControlIssueDetail } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LAPTOP, project, startMachinesHost, STUDIO } from "../../../test/support/chatsHost.ts";
import { eventually } from "../../../test/support/eventually.ts";
import { projectExplorerContract } from "./contract.ts";
import { projectExplorerFeature } from "./feature.ts";
import { explorerResource } from "./resource.ts";
import { addIssueTask, issueTaskLabel } from "./task.ts";

const ref = { environmentId: STUDIO, projectId: "ryco" };
const issue: SourceControlIssueDetail = {
  provider: "github",
  number: 3,
  title: "A small issue",
  url: "https://github.com/example/project/issues/3",
  state: "open",
  updatedAt: Option.none(),
  body: "Description",
  comments: [],
  truncated: false,
};
const reading = WS_METHODS.sourceControlGetIssue;
const posting = WS_METHODS.sourceControlAddIssueComment;
async function setup() {
  const close = vi.fn();
  const subscribeChanges = vi.fn((_input: unknown, _change: (value: IssueChange) => void) => close);
  const started = await startMachinesHost(projectExplorerContract, projectExplorerFeature, {
    api: { issues: { subscribeChanges } },
  });
  started.addMachine(STUDIO, "Studio", "owner", (config) => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: {
        ...config.environment.capabilities,
        issueChanges: true,
        localTasks: true,
        localTaskIssueCreation: true,
      },
    },
  }));
  started.sync([]);
  const resource = explorerResource(started.core, "issues");
  const open = (load = async () => issue) => {
    const reader = resource.open(ref, { kind: "detail", methods: [reading], load });
    const stop = reader.subscribe(() => {});
    return { ...reader, stop };
  };
  return { ...started, openDetail: open, resource, close, subscribeChanges };
}

let host: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  host = await setup();
});
afterEach(() => host.dispose());

describe("one project's explorer", () => {
  it("only offers the three tabs on a known checkout, with live labels", async () => {
    const page = host.open("page", ref);
    expect(page.read().state.tabs.map((tab) => tab.value)).toEqual(["issues", "actions", "jira"]);
    expect(host.open("page", { ...ref, environmentId: LAPTOP }).read().state.tabs).toEqual([]);
    const previous = i18n.getSnapshot().selection;
    try {
      await i18n.select(resolveLocaleSelection("de", ["de"]));
      await eventually(() => expect(page.read().state.action).toContain("Vorgänge"));
    } finally {
      await i18n.select(previous);
    }
  });

  it("refuses a crossed checkout, wrong topic kind and a closed screen", async () => {
    const detail = host.openDetail();
    await eventually(() => expect(detail.read().revision).toBeTruthy());
    const edit = { ...ref, revision: detail.read().revision! };
    const run = vi.fn(async () => ({}));
    await expect(
      host.resource.write({ ...edit, environmentId: LAPTOP }, posting, run, "failed", "detail"),
    ).rejects.toThrow();
    await expect(host.resource.write(edit, posting, run, "failed", "list")).rejects.toThrow();
    detail.stop();
    await expect(host.resource.write(edit, posting, run, "failed", "detail")).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });

  it("drops a delayed reply on a moved checkout and refuses a revision across reconnect", async () => {
    const old = Promise.withResolvers<SourceControlIssueDetail>();
    const load = vi.fn(async () => issue).mockReturnValueOnce(old.promise);
    const detail = host.openDetail(load);
    host.sync([], { projects: [project("ryco", "new-place")] });
    await eventually(() => expect(detail.read().value?.number).toBe(3));
    old.resolve({ ...issue, number: 8 });
    await old.promise;
    expect(detail.read().value?.number).toBe(3);
    const edit = { ...ref, revision: detail.read().revision! };
    host.setConnected(STUDIO, false);
    host.setConnected(STUDIO, true);
    const send = vi.fn(async () => ({}));
    await expect(host.resource.write(edit, posting, send, "failed", "detail")).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    detail.stop();
  });

  it("one change stream keeps refreshing the remaining reader after its first reader leaves", async () => {
    const load = vi.fn(async () => issue);
    const first = host.openDetail(load);
    const second = host.openDetail(load);
    await eventually(() => expect(second.read().revision).toBeTruthy());
    expect(host.subscribeChanges).toHaveBeenCalledTimes(1);
    first.stop();
    expect(host.close).not.toHaveBeenCalled();
    const previous = second.read().revision;
    host.subscribeChanges.mock.calls[0]![1]({ kind: "resync", sequence: 1 });
    await eventually(() => expect(second.read().revision).toBeTruthy());
    expect(second.read().revision).not.toBe(previous);
    expect(load).toHaveBeenCalledTimes(3);
    second.stop();
    expect(host.close).toHaveBeenCalledOnce();
  });

  it("passes the verified issue to the existing owner writer, without a speculative second task", async () => {
    const detail = host.openDetail();
    await eventually(() => expect(detail.read().revision).toBeTruthy());
    expect(issueTaskLabel(ref, issue)).toBe("Add to Tasks");
    expect(issueTaskLabel(ref, { ...issue, provider: "unknown" })).toBeNull();
    const writer = host.core.tasks.runtime.mobileLocalTaskWriter(STUDIO);
    const create = vi.spyOn(writer, "create").mockResolvedValue(null);
    const edit = { ...ref, revision: detail.read().revision! };
    await host.resource.write<typeof ref, { taskId: string | null }, SourceControlIssueDetail>(
      edit,
      WS_METHODS.serverCreateLocalTask,
      (target, _, value) => addIssueTask(host.core, target, value),
      "failed",
      "detail",
    );
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "ryco",
        ensureIssue: expect.objectContaining({ kind: "issue" }),
      }),
    );
    detail.stop();
  });
});
