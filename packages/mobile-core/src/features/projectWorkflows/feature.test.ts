import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import type { SourceControlWorkflowJob, SourceControlWorkflowRun } from "@ryco/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LAPTOP, project, startMachinesHost, STUDIO } from "../../../test/support/chatsHost.ts";
import { projectWorkflowsContract } from "./contract.ts";
import { projectWorkflowsFeature } from "./feature.ts";
import { WORKFLOW_RUN_POLL_MS } from "./model.ts";

const ref = { environmentId: STUDIO, projectId: "ryco" };
const list = { ...ref, attempt: 0 };
const detail = { ...list, runId: "42" };
const log = { ...detail, jobId: "98" };
const cwd = "/work/ryco";

const run: SourceControlWorkflowRun = {
  provider: "github",
  runId: detail.runId,
  workflowName: "CI",
  displayTitle: "Fix scrolling",
  actor: Option.some("dev"),
  event: "push",
  branch: Option.some("main"),
  commit: { oid: "abcdef1234", shortOid: "abcdef1" },
  status: "completed",
  conclusion: Option.some("failure"),
  startedAt: Option.none(),
  updatedAt: Option.some(DateTime.makeUnsafe("2026-10-01T09:30:00Z")),
  durationMs: Option.some(131_000),
  url: "https://github.com/team/repo/actions/runs/42",
};
const finished = { status: "completed", conclusion: Option.some("success") };
const active = { status: "in_progress", conclusion: Option.none() };
const job: SourceControlWorkflowJob = {
  jobId: log.jobId,
  name: "Lint",
  status: "completed",
  conclusion: Option.some("failure"),
  startedAt: Option.none(),
  completedAt: Option.none(),
  durationMs: Option.some(3_720_000),
  url: Option.none(),
  steps: [
    {
      number: 1,
      name: "Install",
      ...finished,
      startedAt: Option.none(),
      completedAt: Option.none(),
      durationMs: Option.some(5_000),
    },
  ],
};
const recent = {
  provider: "github",
  repository: Option.none(),
  pullRequestNumber: Option.none(),
  headSha: Option.none(),
  runs: [{ ...run, runId: "41", updatedAt: Option.none(), ...finished }, run],
} as const;
const jobs = {
  provider: "github",
  runId: detail.runId,
  jobs: [{ ...job, jobId: "97", name: "Build", ...finished }, job],
} as const;
const output = {
  provider: "github",
  runId: log.runId,
  jobId: log.jobId,
  truncated: true,
  log: [
    "2026-02-04T10:03:00.041Z ##[group]Lint",
    "##[warning]Check config",
    "##[endgroup]",
    "##[error]Unexpected character",
    "",
  ].join("\n"),
} as const;
const accepted = {
  provider: "github",
  runId: detail.runId,
  target: "job",
  jobId: log.jobId,
} as const;

type Api = WsRpcClient["sourceControl"];
async function start() {
  const api = {
    listWorkflowRuns: vi.fn<Api["listWorkflowRuns"]>().mockResolvedValue(recent),
    getWorkflowRunJobs: vi.fn<Api["getWorkflowRunJobs"]>().mockResolvedValue(jobs),
    getWorkflowJobLog: vi.fn<Api["getWorkflowJobLog"]>().mockResolvedValue(output),
    rerunWorkflow: vi.fn<Api["rerunWorkflow"]>().mockResolvedValue(accepted),
  };
  const host = await startMachinesHost(projectWorkflowsContract, projectWorkflowsFeature, {
    api: { sourceControl: api },
  });
  host.addMachine(STUDIO, "Studio");
  host.sync([]);
  return { ...host, ...api };
}

let host: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  host = await start();
});
afterEach(async () => {
  host.dispose();
  vi.useRealTimers();
  await i18n.select(resolveLocaleSelection("en", []));
  expect(host.logged).toEqual([]);
});

async function openRun() {
  const page = host.open("detail", detail);
  await host.until(() => expect(page.read().state.loading).toBe(false));
  return page;
}
const german = () => i18n.select(resolveLocaleSelection("de", ["de-DE"]));

describe("workflow runs", () => {
  it("shares the latest 20 runs, orders by time and translates the open detail in place", async () => {
    const tab = host.open("list", list);
    const page = await openRun();
    expect(host.listWorkflowRuns).toHaveBeenCalledExactlyOnceWith({ cwd, limit: 20 });
    expect(host.getWorkflowRunJobs).toHaveBeenCalledExactlyOnceWith({ cwd, runId: "42" });
    expect(tab.read().lists.runs).toMatchObject([
      {
        id: "42",
        workflowName: "CI",
        title: "Fix scrolling",
        branch: "main",
        shortSha: "abcdef1",
        status: "Failed",
        overall: "failing",
        duration: "2m 11s",
      },
      { id: "41", status: "Passed" },
    ]);
    expect(page.read().state).toMatchObject({
      run: tab.read().lists.runs[0],
      activity: "push · by @dev",
      title: "CI",
      link: { url: run.url, label: "Open on GitHub" },
      rerunFailed: "Re-run failed jobs",
      jobs: "Jobs",
      count: "2",
    });
    expect(page.read().lists.jobs).toMatchObject([
      {
        id: "98",
        status: "Failed",
        duration: "1h 2m",
        log: "Log",
        rerun: "Re-run",
        steps: [{ name: "Install", status: "Passed", duration: "5s" }],
      },
      { id: "97", status: "Passed", rerun: null },
    ]);
    await german();
    await host.until(() => expect(page.read().state.link?.label).toBe("Auf GitHub öffnen"));
    expect(page.read().state.activity).toBe("push · von @dev");
    expect(tab.read().lists.runs[0]).toMatchObject({
      accessibilityLabel: "CI, Fehlgeschlagen",
      duration: "2 Min. 11 Sek.",
    });
    expect(page.read().lists.jobs[0]).toMatchObject({
      status: "Fehlgeschlagen",
      duration: "1 Std. 2 Min.",
      rerun: "Erneut ausführen",
      steps: [{ status: "Erfolgreich", duration: "5 Sek." }],
    });
    expect(host.listWorkflowRuns).toHaveBeenCalledTimes(1);
    expect(host.getWorkflowRunJobs).toHaveBeenCalledTimes(1);
    expect(host.getWorkflowJobLog).not.toHaveBeenCalled();
  });

  it("reads jobs directly for an older link and refreshes on a new attempt", async () => {
    host.listWorkflowRuns.mockResolvedValueOnce({ ...recent, runs: [] });
    const tab = host.open("list", list);
    const page = await openRun();
    expect(tab.read().state.empty).toBe("No workflow runs");
    expect(page.read().state).toMatchObject({
      run: null,
      title: "Workflow run",
      rerunFailed: null,
      problem: null,
    });
    expect(page.read().lists.jobs[0]?.rerun).toBe("Re-run");
    tab.close();
    const next = host.open("list", { ...list, attempt: 1 });
    await host.until(() => expect(next.read().state.loading).toBe(false));
    expect(next.read().lists.runs).toHaveLength(2);
    expect(host.listWorkflowRuns).toHaveBeenCalledTimes(2);
  });

  it("keeps the summary on a jobs failure and rejects non-web or authenticated links", async () => {
    host.listWorkflowRuns.mockResolvedValueOnce({
      ...recent,
      runs: [{ ...run, url: "ryco://task/5" }],
    });
    host.getWorkflowRunJobs.mockRejectedValue(new Error("host detail"));
    const page = await openRun();
    expect(page.read().state).toMatchObject({
      title: "CI",
      link: null,
      problem: "Couldn’t load the jobs for this run.",
      empty: null,
    });
    expect(host.getWorkflowRunJobs).toHaveBeenCalledTimes(2);
    page.close();
    host.listWorkflowRuns.mockResolvedValueOnce({
      ...recent,
      runs: [{ ...run, url: "https://user:password@example.test/jobs" }],
    });
    const next = host.open("detail", { ...detail, attempt: 1 });
    await host.until(() => expect(next.read().state.loading).toBe(false));
    expect(next.read().state.link).toBeNull();
    expect(JSON.stringify(next.read())).not.toContain("password");
  });

  it("polls queued runs and active jobs every 15 seconds, stopping when finished or closed", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    host.listWorkflowRuns.mockResolvedValueOnce({
      ...recent,
      runs: [{ ...run, status: "queued", conclusion: Option.none() }],
    });
    host.getWorkflowRunJobs
      .mockResolvedValueOnce({ ...jobs, jobs: [{ ...job, ...active }] })
      .mockResolvedValueOnce({ ...jobs, jobs: [{ ...job, ...active }] });
    const tab = host.open("list", list);
    const page = host.open("detail", detail);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(host.listWorkflowRuns).toHaveBeenCalledTimes(1);
    expect(host.getWorkflowRunJobs).toHaveBeenCalledTimes(1);
    expect(tab.read().lists.runs[0]?.status).toBe("Queued");
    await vi.advanceTimersByTimeAsync(1);
    expect(tab.read().lists.runs[0]?.status).toBe("Failed");
    expect(page.read().lists.jobs[0]?.status).toBe("Running");
    await vi.advanceTimersByTimeAsync(WORKFLOW_RUN_POLL_MS * 2);
    expect(host.getWorkflowRunJobs).toHaveBeenCalledTimes(3);
    expect(host.listWorkflowRuns).toHaveBeenCalledTimes(3);
    expect(page.read().lists.jobs[0]?.status).toBe("Failed");
    host.getWorkflowRunJobs.mockResolvedValue({ ...jobs, jobs: [{ ...job, ...active }] });
    const pending = host.open("detail", { ...detail, attempt: 1 });
    await vi.advanceTimersByTimeAsync(0);
    pending.close();
    await vi.advanceTimersByTimeAsync(WORKFLOW_RUN_POLL_MS);
    expect(host.getWorkflowRunJobs).toHaveBeenCalledTimes(4);
  });

  it("does not accept malformed routes or display logs and jobs from a different run", async () => {
    const bad = host.open("detail", { ...detail, runId: "../123" });
    await host.until(() => expect(bad.read().state.loading).toBe(false));
    expect(bad.read().state.problem).toBeTruthy();
    expect(host.getWorkflowRunJobs).not.toHaveBeenCalled();
    expect(host.listWorkflowRuns).not.toHaveBeenCalled();
    host.getWorkflowRunJobs.mockResolvedValue({ ...jobs, runId: "other" });
    const page = await openRun();
    expect(page.read().state.problem).toBeTruthy();
    expect(page.read().lists.jobs).toEqual([]);
    host.getWorkflowJobLog.mockResolvedValue({ ...output, jobId: "other" });
    const sheet = host.open("log", log);
    await host.until(() => expect(sheet.read().state.loading).toBe(false));
    expect(sheet.read().state.problem).toBeTruthy();
    expect(sheet.read().lists.lines).toEqual([]);
  });

  it("anchors the first error by line ID after dropping timestamps and group ends", async () => {
    const sheet = host.open("log", log);
    await host.until(() => expect(sheet.read().state.loading).toBe(false));
    expect(host.getWorkflowJobLog).toHaveBeenCalledExactlyOnceWith({
      cwd,
      runId: detail.runId,
      jobId: log.jobId,
    });
    expect(sheet.read().lists.lines).toEqual([
      { id: "0", text: "Lint", tone: "group" },
      { id: "1", text: "Check config", tone: "warning" },
      { id: "3", text: "Unexpected character", tone: "error" },
    ]);
    expect(sheet.read().state).toMatchObject({
      firstError: { id: "3", label: "First error" },
      done: "Done",
      truncated: "Only the end of a long log was sent.",
    });
    await german();
    await host.until(() => expect(sheet.read().state.done).toBe("Fertig"));
    expect(sheet.read().state.firstError?.label).toBe("Erster Fehler");
    expect(host.getWorkflowJobLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...host.storage])).not.toContain("Unexpected character");
    host.goOffline(STUDIO);
    await host.until(() => expect(sheet.read().lists.lines).toEqual([]));
    expect(sheet.read().state.firstError).toBeNull();
  });
});

describe("re-running failures", () => {
  it("scopes both requests to the open run, refreshes active readers and retires the revision", async () => {
    const tab = host.open("list", list);
    const page = await openRun();
    const payload = {
      ...ref,
      runId: detail.runId,
      jobId: "98",
      revision: page.read().state.revision,
    };
    const single = await host.run("rerun", payload);
    expect(single.value).toEqual({ notice: "Re-run requested for Lint." });
    expect(host.rerunWorkflow).toHaveBeenCalledExactlyOnceWith({
      cwd,
      runId: "42",
      target: "job",
      jobId: "98",
    });
    await host.until(() => expect(page.read().state.rerunFailed).toBeTruthy());
    expect(page.read().state.revision).not.toBe(payload.revision);
    expect(host.getWorkflowRunJobs).toHaveBeenCalledTimes(2);
    expect(host.listWorkflowRuns).toHaveBeenCalledTimes(2);
    expect((await host.run("rerun", payload)).error?.code).toBe("failed");
    await german();
    host.listWorkflowRuns.mockResolvedValue({ ...recent, runs: [{ ...run, ...active }] });
    const all = await host.run("rerun", {
      ...payload,
      revision: page.read().state.revision,
      jobId: null,
    });
    expect(all.value).toEqual({ notice: "Neuer Lauf für die fehlgeschlagenen Jobs angefordert." });
    expect(host.rerunWorkflow).toHaveBeenLastCalledWith({
      cwd,
      runId: "42",
      target: "failed-jobs",
    });
    await host.until(() => expect(tab.read().lists.runs[0]?.status).toBe("Läuft"));
    expect(page.read().state.rerunFailed).toBeNull();
    expect(host.rerunWorkflow).toHaveBeenCalledTimes(2);
  });

  it("refuses another run, a passed or absent job, and a stale or closed checkout", async () => {
    const page = await openRun();
    const payload = {
      ...ref,
      runId: detail.runId,
      jobId: log.jobId,
      revision: page.read().state.revision,
    };
    for (const change of [
      { runId: "41" },
      { jobId: "97" },
      { jobId: "other" },
      { environmentId: LAPTOP },
    ]) {
      expect((await host.run("rerun", { ...payload, ...change })).error?.code).toBe("failed");
    }
    host.sync([], { projects: [project("ryco", "moved")] });
    expect((await host.run("rerun", payload)).error?.code).toBe("failed");
    await host.until(() => expect(page.read().state.rerunFailed).toBeTruthy());
    const revision = page.read().state.revision;
    page.close();
    expect((await host.run("rerun", { ...payload, revision })).error?.code).toBe("failed");
    expect(host.rerunWorkflow).not.toHaveBeenCalled();
  });

  it("serializes duplicate taps and localizes host refusals without exposing host errors", async () => {
    const page = await openRun();
    const payload = {
      ...ref,
      runId: detail.runId,
      jobId: log.jobId,
      revision: page.read().state.revision,
    };
    const gate = Promise.withResolvers<never>();
    host.rerunWorkflow.mockReturnValueOnce(gate.promise);
    const first = host.run("rerun", payload);
    await host.until(() => expect(page.read().state.rerunning).toBe("Re-running…"));
    expect((await host.run("rerun", payload)).error?.code).toBe("failed");
    gate.reject(new Error("permission denied: private"));
    expect((await first).error?.message).toBe(
      "Check your repository permissions and whether your token can run workflows.",
    );
    expect(host.rerunWorkflow).toHaveBeenCalledTimes(1);
    await german();
    host.rerunWorkflow.mockRejectedValueOnce(new Error("422 cannot rerun: private"));
    expect((await host.run("rerun", payload)).error?.message).toBe(
      "Der Anbieter kann diesen Workflow oder Job derzeit nicht erneut ausführen.",
    );
  });
});
