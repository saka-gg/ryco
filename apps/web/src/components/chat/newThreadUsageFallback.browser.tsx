import {
  describeNewDraftUsageFallback,
  type NewDraftUsageFallback,
} from "@ryco/client-runtime/state/settings/usageFallback";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
  type ServerProvider,
} from "@ryco/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { DraftId } from "../../composerDraftStore";
import { useNewThreadUsageFallbackStore } from "../../newThreadUsageFallbackStore";
import { useNewThreadUsageFallbackBannerItem } from "./newThreadUsageFallback";

const DRAFT = DraftId.make("draft-usage-fallback");
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CODEX = ProviderInstanceId.make("codex");

const provider = (
  instanceId: ProviderInstanceId,
  driver: string,
  name: string,
): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make(driver),
  displayName: name,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  availability: "available",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-04T09:00:00.000Z",
  models: [
    { slug: "claude-sonnet-4-5", name: "Sonnet 4.5", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
});
const PROVIDERS = [
  provider(CLAUDE, "claudeAgent", "Claude"),
  provider(CODEX, "codex", "Codex"),
  provider(ProviderInstanceId.make("grok"), "grok", "Grok"),
];
const FROM: ModelSelection = { instanceId: CLAUDE, model: "claude-sonnet-4-5", options: [] };
const TO: ModelSelection = { instanceId: CODEX, model: "gpt-5.4", options: [] };

function Banner(props: {
  readonly activeInstanceId: ProviderInstanceId;
  readonly selectModel: (draftId: DraftId, selection: ModelSelection) => void;
}) {
  const item = useNewThreadUsageFallbackBannerItem({
    draftId: DRAFT,
    activeInstanceId: props.activeInstanceId,
    selectModel: props.selectModel,
  });
  if (!item) return <div data-testid="no-banner" />;
  return (
    <div data-testid="banner">
      <p>{item.title}</p>
      <p>{item.description}</p>
      {item.actions}
    </div>
  );
}

function show(fallback: NewDraftUsageFallback) {
  useNewThreadUsageFallbackStore
    .getState()
    .set(DRAFT, { fallback, copy: describeNewDraftUsageFallback(fallback, PROVIDERS) });
}

describe("useNewThreadUsageFallbackBannerItem", () => {
  afterEach(() => {
    useNewThreadUsageFallbackStore.getState().set(DRAFT, null);
  });

  it("offers another provider on the limited default and switches to it on request", async () => {
    show({
      from: FROM,
      to: TO,
      kind: "provider",
      action: "offered",
      resetAt: null,
      skipped: [
        { instanceId: ProviderInstanceId.make("grok"), reason: "signed-out", resetAt: null },
      ],
    });
    const selectModel = vi.fn();
    const screen = await render(<Banner activeInstanceId={CLAUDE} selectModel={selectModel} />);
    await expect.element(screen.getByText("Claude · Sonnet 4.5 is out of usage")).toBeVisible();
    await expect
      .element(screen.getByText(/No other Claude account has usage left; Codex · GPT-5.4 has\./))
      .toBeVisible();
    await expect.element(screen.getByText(/Skipped: Grok \(signed out\)\./)).toBeVisible();
    await screen.getByRole("button", { name: "Use Codex · GPT-5.4" }).click();
    expect(selectModel).toHaveBeenCalledWith(DRAFT, TO);
    await expect.element(screen.getByTestId("no-banner")).toBeInTheDocument();
  });

  it("shows a switch on the new provider and hides once the draft runs on another", async () => {
    show({ from: FROM, to: TO, kind: "provider", action: "switched", resetAt: null, skipped: [] });
    const selectModel = vi.fn();
    const screen = await render(<Banner activeInstanceId={CLAUDE} selectModel={selectModel} />);
    await expect.element(screen.getByTestId("no-banner")).toBeInTheDocument();
    await screen.rerender(<Banner activeInstanceId={CODEX} selectModel={selectModel} />);
    await screen.getByRole("button", { name: "Use Claude · Sonnet 4.5 anyway" }).click();
    expect(selectModel).toHaveBeenCalledWith(DRAFT, FROM);
  });

  it("says when nothing else can take the thread, without an action", async () => {
    show({
      from: FROM,
      to: null,
      kind: "provider",
      action: "none",
      resetAt: null,
      skipped: [{ instanceId: CODEX, reason: "out-of-usage", resetAt: null }],
    });
    const screen = await render(<Banner activeInstanceId={CLAUDE} selectModel={vi.fn()} />);
    await expect
      .element(screen.getByText(/No other provider with usage left can take this thread\./))
      .toBeVisible();
    await expect.element(screen.getByText(/Codex \(out of usage\)/)).toBeVisible();
    expect(screen.container.querySelectorAll("button")).toHaveLength(0);
  });
});
