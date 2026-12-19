import "../../../index.css";
import "../projects.css";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import { cdpSession } from "../../../../test/browserPointer";
import GitHubBoard from "./GitHubBoard";
import { appLocalStorage } from "~/hooks/useLocalStorage";
import { ProjectsTestHarness, projectsTestSearchLog } from "../testing/ProjectsTestHarness";
import {
  LOCAL_ENV,
  RYCO_LOCAL,
  resetProjectsFixtureState,
  seedProjectsFixtureStore,
} from "../testing/projectFixtures";
import { boardFixture } from "./boardTestFixture";
import { readBoard, useBoardConnection } from "./boardConnection";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("./boardConnection", () => ({
  readBoard: vi.fn(),
  useBoardConnection: vi.fn(),
}));
const url = "https://github.com/orgs/example/projects/3/views/2";
const key = `ryco:github-board:v1:${JSON.stringify(["local-fixture", LOCAL_ENV, RYCO_LOCAL])}`;

describe("GitHub board in the project page", () => {
  beforeEach(() => {
    seedProjectsFixtureStore();
    appLocalStorage.removeItem(key);
    vi.mocked(useBoardConnection).mockReturnValue({
      owner: "local-fixture",
      generation: "connected-once",
      unavailable: null,
    });
    vi.mocked(readBoard).mockReset().mockResolvedValue(boardFixture());
  });
  afterEach(() => {
    resetProjectsFixtureState();
    appLocalStorage.removeItem(key);
    projectsTestSearchLog.clear();
  });

  it("opens from Map by keyboard, groups real controls and filters fixture issue/PR cards", async () => {
    await page.viewport(1000, 780);
    const screen = await render(
      <ProjectsTestHarness
        width={1000}
        height={780}
        initialSearch={{ env: LOCAL_ENV, project: RYCO_LOCAL, view: "map" }}
      />,
    );
    try {
      const current = screen.getByRole("radio", { name: "Map" });
      const mapButton = current.element();
      if (mapButton instanceof HTMLElement) mapButton.focus();
      await userEvent.keyboard("{ArrowRight}");
      await expect
        .element(screen.getByRole("radio", { name: "Board" }))
        .toHaveAttribute("aria-checked", "true");
      await screen.getByRole("textbox", { name: "GitHub project view URL" }).fill(url);
      await screen.getByRole("button", { name: "Open board" }).click();
      await expect.element(screen.getByText("42 of 42 cards")).toBeVisible();
      expect(readBoard).toHaveBeenLastCalledWith(LOCAL_ENV, { viewUrl: url });
      await expect
        .element(screen.getByRole("link", { name: "Linked PR #88" }))
        .toHaveAttribute("href", "https://github.com/example/sample/pull/88");
      await expect.element(screen.getByText("2026-03-31")).toBeVisible();
      expect(screen.container.querySelector('[aria-label="Done"] ul')?.children.length).toBe(0);
      await screen
        .getByRole("combobox", { name: "Priority", exact: true })
        .selectOptions("option:Next");
      await expect.element(screen.getByText("14 of 42 cards")).toBeVisible();
      await screen
        .getByRole("combobox", { name: "Priority", exact: true })
        .selectOptions("missing");
      await expect.element(screen.getByText("14 of 42 cards")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Improve release notes (1)");
      expect(appLocalStorage.getItem(key)).toContain("github.com");
      expect(appLocalStorage.getItem(key)).not.toContain("Workspace planning");
      await screen.getByRole("radio", { name: "Settings" }).click();
      await screen.getByRole("radio", { name: "Board" }).click();
      await expect.element(screen.getByText("42 of 42 cards")).toBeVisible();
      expect(vi.mocked(readBoard)).toHaveBeenCalledTimes(2);
      await screen.getByRole("combobox", { name: "Sort", exact: true }).selectOptions("priority");
      expect(screen.container.querySelector('[aria-label="In review"] li a')?.textContent).toBe(
        "Measure cache hit rate (2)",
      );
      await screen.getByText("Map custom fields").click();
      await screen
        .getByRole("combobox", { name: "Priority field", exact: true })
        .selectOptions("Impact");
      await expect
        .poll(() => vi.mocked(readBoard).mock.lastCall)
        .toEqual([LOCAL_ENV, { viewUrl: url, priorityField: "Impact" }]);
    } finally {
      await screen.unmount();
    }
  });

  it("hides private rows during refresh, rejects stale responses and clears denied reads", async () => {
    await page.viewport(820, 740);
    await cdpSession().send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    appLocalStorage.setItem(key, JSON.stringify({ url, priority: "", date: "" }));
    const screen = await render(
      <ProjectsTestHarness
        width={820}
        height={740}
        initialSearch={{ env: LOCAL_ENV, project: RYCO_LOCAL, view: "board" }}
      />,
    );
    try {
      await expect.element(screen.getByText("42 of 42 cards")).toBeVisible();
      expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(true);
      const shell = screen.container.querySelector(".projects-view-enter");
      if (!shell) throw new Error("Missing board shell");
      expect(getComputedStyle(shell).animationName).toBe("none");
      const bounds = screen.container.getBoundingClientRect();
      expect(
        screen.getByRole("region", { name: "Status columns" }).element().getBoundingClientRect()
          .right,
      ).toBeLessThanOrEqual(bounds.right + 1);
      let finishOld: (result: ReturnType<typeof boardFixture>) => void = () => {};
      const old = new Promise<ReturnType<typeof boardFixture>>((resolve) => {
        finishOld = resolve;
      });
      vi.mocked(readBoard)
        .mockImplementationOnce(() => old)
        .mockRejectedValueOnce(new Error("Project access denied."));
      await screen.getByRole("button", { name: "Refresh" }).click();
      await expect.element(screen.getByText("Reading the saved view from GitHub…")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Improve release notes (1)");
      await screen.getByRole("button", { name: "Refresh" }).click();
      await expect.element(screen.getByText("Project access denied.")).toBeVisible();
      finishOld(boardFixture());
      await old;
      await vi.waitFor(() => expect(screen.container.textContent).toContain("Board unavailable"));
      expect(screen.container.textContent).not.toContain("Improve release notes (1)");
    } finally {
      await cdpSession().send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "" }],
      });
      await screen.unmount();
    }
  });

  it("discards private cards on account change and on loss of owner access", async () => {
    appLocalStorage.setItem(key, JSON.stringify({ url, priority: "", date: "" }));
    const board = () => <GitHubBoard environmentId={LOCAL_ENV} projectId={RYCO_LOCAL} />;
    const screen = await render(board());
    try {
      await expect.element(screen.getByText("42 of 42 cards")).toBeVisible();
      vi.mocked(useBoardConnection).mockReturnValue({
        owner: "second",
        generation: "another",
        unavailable: null,
      });
      await screen.rerender(board());
      await expect.element(screen.getByText("Connect a GitHub board")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Workspace planning");
      expect(readBoard).toHaveBeenCalledTimes(1);
      vi.mocked(useBoardConnection).mockReturnValue({
        owner: "local-fixture",
        generation: "new",
        unavailable: "Access revoked.",
      });
      await screen.rerender(board());
      await expect.element(screen.getByText("Access revoked.")).toBeVisible();
      expect(screen.container.textContent).not.toContain("Workspace planning");
      expect(readBoard).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
    }
  });
});
