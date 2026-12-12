import "../../index.css";
import { EnvironmentId } from "@ryco/contracts";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import { IssuesTab } from "./IssuesTab";
import { PullRequestsTab } from "./PullRequestsTab";
import type { IssueStateFilter } from "./StateFilterButtons";

const reads = vi.hoisted(() => {
  function row(number: number, state: string) {
    return {
      number,
      provider: "github",
      title: `Keyboard ${number}`,
      state,
      url: `https://example.test/${number}`,
    };
  }
  function ready(...data: Array<ReturnType<typeof row>>) {
    return { data, isLoading: false, isFetching: false, error: null };
  }
  return {
    useSourceControlIssueList: () => ready(row(1, "open")),
    useSourceControlChangeRequestList: () => ready(row(2, "merged")),
    useSourceControlIssueSearch: vi.fn(() => ready(row(101, "open"), row(102, "closed"))),
    useSourceControlChangeRequestSearch: vi.fn(() => ready(row(103, "merged"), row(104, "closed"))),
    invalidateSourceControlIssueLists: vi.fn(),
    invalidateSourceControlChangeRequestLists: vi.fn(),
  };
});

vi.mock("~/rpc/useSourceControl", () => reads);
vi.mock("../issues/NewIssueDialog", () => ({ NewIssueDialog: () => null }));
vi.mock("./usePrCheckPassNotifications", () => ({ usePrCheckPassNotifications: () => undefined }));
vi.mock("~/hooks/useSettings", () => ({ useSettings: () => "manual" }));

const baseProps = {
  environmentId: EnvironmentId.make("local"),
  cwd: "/repo",
  searchInputRef: { current: null },
  onSelect: vi.fn(),
  density: "compact" as const,
};

function Issues() {
  const [state, setState] = useState<IssueStateFilter>("open");
  const [query, setQuery] = useState("keyboard");
  return (
    <IssuesTab
      {...baseProps}
      query={query}
      onQueryChange={setQuery}
      stateFilter={state}
      onStateFilterChange={setState}
    />
  );
}

describe("Explorer search", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("expands local matches, narrows older servers' replies and drops superseded results", async () => {
    const screen = await render(<Issues />);
    try {
      await page.getByRole("button", { name: "Search all results" }).click();
      expect(document.body.textContent).toContain("Keyboard 101");
      expect(document.body.textContent).not.toContain("Keyboard 102");
      expect(document.body.textContent).toContain("Some matches may be missing");
      await page.getByRole("button", { name: "Closed" }).click();
      expect(reads.useSourceControlIssueSearch).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: "keyboard", state: "closed", enabled: true }),
      );
      expect(document.body.textContent).toContain("Keyboard 102");
      expect(document.body.textContent).not.toContain("Keyboard 101");
      await page.getByRole("textbox").fill("");
      expect(document.body.textContent).not.toContain("Keyboard 102");
      await page.getByRole("button", { name: "Refresh" }).click();
      expect(reads.invalidateSourceControlIssueLists).toHaveBeenCalledOnce();
    } finally {
      await screen.unmount();
    }
  });

  it("sends the merged filter and keeps the first page when expanding pull requests", async () => {
    const screen = await render(
      <PullRequestsTab
        {...baseProps}
        query="keyboard"
        onQueryChange={vi.fn()}
        stateFilter="merged"
        onStateFilterChange={vi.fn()}
      />,
    );
    try {
      await page.getByRole("button", { name: "Search all results" }).click();
      expect(reads.useSourceControlChangeRequestSearch).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: "keyboard", state: "merged", enabled: true }),
      );
      expect(document.body.textContent).toContain("Keyboard 2");
      expect(document.body.textContent).toContain("Keyboard 103");
      expect(document.body.textContent).not.toContain("Keyboard 104");
    } finally {
      await screen.unmount();
    }
  });
});
