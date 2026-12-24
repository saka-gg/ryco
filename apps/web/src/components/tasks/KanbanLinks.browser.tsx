import "../../index.css";
import { useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import { EnvironmentId, ProjectId, type LocalTaskLink } from "@ryco/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import { KanbanLinks } from "./KanbanLinks";
import { PROJECT, source, task } from "./taskBoard.testUtils";

const env = EnvironmentId.make("node-a");
const machine = { environmentId: env, connected: true, writable: true, session: {} };
const navigate = vi.fn();
const create = vi.fn();
const save = vi.fn();
const canWrite = vi.fn();
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ navigate }),
}));
vi.mock("~/hooks/useChatsAvailability", () => ({ useEnvironmentServerConfigSelector: () => true }));
vi.mock("~/hostedHub/capabilities", () => ({
  useHostedRpcCapability: () => ({ allowed: true }),
  readHostedRpcCapability: () => ({ allowed: true }),
}));
vi.mock("./useLocalTasks", () => ({
  useLocalTasksSync: () => {},
  localTaskWriterFor: () => ({ create }),
}));
vi.mock("./useTaskBoard", () => ({
  useTaskMachines: () => ({ machines: [machine] }),
  canWriteTask: () => canWrite(),
  saveBoardCard: (...args: unknown[]) => save(...args),
}));

const pr = { kind: "pr", number: 12, url: "https://github.com/acme/ryco/pull/12" } as const;
const issue = { kind: "issue", number: 12, url: "https://github.com/acme/ryco/issues/12" } as const;
afterEach(() => {
  vi.clearAllMocks();
  useLocalTasksStore.setState({ byEnvironment: {} });
});
async function open(link: LocalTaskLink) {
  await page.viewport(1040, 780);
  const { tasks } = source(env, [
    task("existing", { title: "Already tracked", links: [pr] }),
    task("Another checkout", { projectId: ProjectId.make("other") }),
    task("Other repository", { links: [{ ...pr, url: "https://github.com/other/ryco/pull/12" }] }),
    task("release", { title: "Plan release", links: [issue], revision: 4 }),
    task("Not linked"),
  ]);
  useLocalTasksStore.setState({ byEnvironment: { [env]: tasks } });
  canWrite.mockReturnValue(true);
  const screen = await render(
    <KanbanLinks environmentId={env} projectId={PROJECT} title="Fix" link={link} />,
  );
  await page.getByRole("button", { name: /Kanban/ }).click();
  return screen;
}

it("opens the right project card and adds a PR to another task without losing its issue", async () => {
  save.mockResolvedValue("saved");
  const screen = await open(pr);
  await expect.element(page.getByText("Other repository")).not.toBeInTheDocument();
  await expect.element(page.getByText("Another checkout")).not.toBeInTheDocument();
  await page.getByText("Already tracked").click();
  expect(navigate).toHaveBeenCalledWith({
    to: "/kanban",
    search: { env, project: PROJECT, task: "existing" },
  });
  await page.getByRole("textbox", { name: "Find a project task" }).fill("release");
  await expect.element(page.getByText("Not linked")).not.toBeInTheDocument();
  await page.getByText("Plan release").click();
  expect(save).toHaveBeenCalledWith(machine, {
    taskId: "release",
    expectedRevision: 4,
    links: [issue, pr],
  });
  await screen.unmount();
});

it("checks session readiness before linking and creates a task with its PR atomically", async () => {
  const link = { ...pr, number: 17, url: "https://github.com/acme/ryco/pull/17" };
  const screen = await open(link);
  canWrite.mockReturnValue(false);
  await page.getByText("Plan release").click();
  expect(save).not.toHaveBeenCalled();
  await expect.element(page.getByRole("alert")).toBeVisible();
  canWrite.mockReturnValue(true);
  create.mockResolvedValue(task("New PR"));
  await page.getByText("Create linked task").click();
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ projectId: PROJECT, title: "Fix", links: [link] }),
  );
  await screen.unmount();
});

it("uses the node's issue deduplication when creating an issue task", async () => {
  const link = { ...issue, number: 17, url: "https://github.com/acme/ryco/issues/17" };
  const screen = await open(link);
  create.mockResolvedValue(task("New issue"));
  await page.getByText("Create linked task").click();
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ projectId: PROJECT, title: "Fix", ensureIssue: link }),
  );
  await screen.unmount();
});

it("only associates Jira issues with the matching site and key", async () => {
  const link = {
    kind: "workItem",
    provider: "jira",
    key: "WEB-7",
    url: "https://example.atlassian.net/browse/WEB-7",
  } as const;
  const screen = await open(link);
  create.mockResolvedValue(task("New Jira task"));
  await page.getByText("Create linked task").click();
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ projectId: PROJECT, ensureIssue: link }),
  );
  await screen.unmount();
  const invalid = await render(
    <KanbanLinks
      environmentId={env}
      projectId={PROJECT}
      title="Fix"
      link={{ ...link, key: "WEB-8" }}
    />,
  );
  await expect.element(page.getByRole("button", { name: /Kanban/ })).not.toBeInTheDocument();
  await invalid.unmount();
});
