import "../../index.css";

import { page } from "vite-plus/test/browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";
import { useState } from "react";

import { deriveAgentPanelModel, type AgentPanelModel } from "../../threadWorkspaceViewModel";
import { makeRuntimeAgent } from "../agents/agentRosterTestFixtures";
import { AgentSpawnRow } from "./AgentSpawnRow";

function Harness(props: {
  model: AgentPanelModel;
  agentTaskIds?: ReadonlyArray<string>;
  onOpenAgents: () => void;
  onOpenAgent: (agentId: string) => void;
}) {
  const [expanded, setExpanded] = useState<boolean | undefined>(undefined);
  return (
    <div className="w-[640px]">
      <AgentSpawnRow
        spawn={{ workflowId: null, agentTaskIds: props.agentTaskIds ?? ["a", "b"] }}
        model={props.model}
        expanded={expanded}
        onExpandedChange={setExpanded}
        onOpenAgents={props.onOpenAgents}
        onOpenAgent={props.onOpenAgent}
      />
    </div>
  );
}

describe("AgentSpawnRow", () => {
  let mounted: Awaited<ReturnType<typeof render>> | null = null;

  afterEach(async () => {
    await mounted?.unmount().catch(() => {});
    mounted = null;
    document.body.innerHTML = "";
  });

  it("reads as finished with its cost once settled, and calls out failures", async () => {
    const model = deriveAgentPanelModel({
      agents: [
        makeRuntimeAgent("a", {
          title: "fix:window-capture",
          status: "completed",
          usage: { totalTokens: 1_300_000 },
        }),
        makeRuntimeAgent("b", { title: "fix:paste-recall", status: "failed" }),
      ],
    });

    mounted = await render(<Harness model={model} onOpenAgents={vi.fn()} onOpenAgent={vi.fn()} />);

    const row = page.getByRole("button", { name: "2 agents finished, 1 failed" });
    await expect.element(row).toBeVisible();
    expect(row.element().getAttribute("title")).toBe("1.3M tokens");
    // Nobody works: the agents stay behind the line until it is opened.
    await expect.element(row).toHaveAttribute("aria-expanded", "false");
  });

  it("lists what each agent is at while they work, opens one, and closes once they are through", async () => {
    const onOpenAgents = vi.fn();
    const onOpenAgent = vi.fn();
    const model = deriveAgentPanelModel({
      agents: [
        makeRuntimeAgent("a", {
          title: "Trace t3code worktree flow",
          progress: "Running Show repo HEAD",
          updatedAt: "2026-08-10T10:00:05.000Z",
        }),
        makeRuntimeAgent("b", {
          title: "Trace Ryco worktree flow",
          progress: "Reading ComposerPrimaryActions.tsx",
          firstSeenAt: "2026-08-10T10:00:01.000Z",
          updatedAt: "2026-08-10T10:00:09.000Z",
        }),
      ],
    });

    mounted = await render(
      <Harness model={model} onOpenAgents={onOpenAgents} onOpenAgent={onOpenAgent} />,
    );

    const row = page.getByRole("button", { name: /2 agents (at work|finished)/ });
    await expect.element(row).toBeVisible();
    expect(row.element().textContent).toContain("2 agents at work");
    expect(row.element().getBoundingClientRect().height).toBeLessThanOrEqual(32);
    await expect.element(row).toHaveAttribute("aria-expanded", "true");
    const lines = [...document.querySelectorAll<HTMLElement>("[data-agent-row]")];
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => line.textContent).join()).toContain("Running Show repo HEAD");

    await page.getByRole("button", { name: /Open Trace t3code worktree flow/ }).click();
    expect(onOpenAgent).toHaveBeenCalledWith("a");
    // Every agent is listed: nothing more to look for in the panel.
    expect(document.body.textContent).not.toContain("Agents panel");

    await mounted.rerender(
      <Harness
        model={deriveAgentPanelModel({
          agents: ["a", "b"].map((id) =>
            makeRuntimeAgent(id, { title: `Agent ${id}`, status: "completed" }),
          ),
        })}
        onOpenAgents={onOpenAgents}
        onOpenAgent={onOpenAgent}
      />,
    );
    // It stays open for a moment, so the last one is seen to finish.
    await expect.element(row).toMatchTextContent("2 agents finished");
    await expect.element(row).toHaveAttribute("aria-expanded", "true");
    await expect.element(row).toHaveAttribute("aria-expanded", "false");
  });

  it("points to the Agents panel for the agents it does not list", async () => {
    const onOpenAgents = vi.fn();
    mounted = await render(
      <Harness
        agentTaskIds={["a", "b", "c", "d"]}
        model={deriveAgentPanelModel({
          agents: ["a", "b"].map((id) => makeRuntimeAgent(id, { title: `Agent ${id}` })),
        })}
        onOpenAgents={onOpenAgents}
        onOpenAgent={vi.fn()}
      />,
    );
    await page.getByRole("button", { name: "2 more in the Agents panel" }).click();
    expect(onOpenAgents).toHaveBeenCalledOnce();
  });
});
