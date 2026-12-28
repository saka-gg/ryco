import "../../index.css";

import type { HubNearbyAction, HubNearbyRequest, HubNearbyState } from "@ryco/contracts";
import { page } from "vite-plus/test/browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

const { act, node } = vi.hoisted(() => ({
  act: vi.fn<(action: HubNearbyAction) => Promise<HubNearbyState>>(),
  node: { state: null as HubNearbyState | null },
}));
vi.mock("../../environments/primary/nearbyAdding", () => ({
  fetchHubNearby: async () => node.state!,
  actOnHubNearby: act,
}));

import { HubNearbyRows } from "./HubNearbyRows";

const idle: HubNearbyState = {
  availability: "available",
  findable: false,
  until: null,
  request: null,
};
const request: HubNearbyRequest = {
  id: "A".repeat(22),
  name: "MacBook Pro",
  address: "192.168.1.20",
  code: "482913",
  state: "asking",
  expiresAt: new Date(Date.now() + 120_000).toISOString() as HubNearbyRequest["expiresAt"],
};
const findable: HubNearbyState = {
  ...idle,
  findable: true,
  until: new Date(Date.now() + 15 * 60_000).toISOString() as NonNullable<HubNearbyState["until"]>,
};

let mounted: Awaited<ReturnType<typeof render>> | null = null;
const onAdding = vi.fn();
const show = async (state: HubNearbyState) => {
  node.state = state;
  act.mockImplementation(async () => node.state!);
  mounted = await render(<HubNearbyRows onAdding={onAdding} />);
};
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  act.mockReset();
  onAdding.mockReset();
});

describe("being added from another device", () => {
  it("is found only after the person asked for it, and shows who wants to add it", async () => {
    await show(idle);
    const open = page.getByRole("button", { name: "Let it be found" });
    await expect.element(open).toBeVisible();
    expect(act).not.toHaveBeenCalled();
    node.state = findable;
    await open.click();
    expect(act).toHaveBeenLastCalledWith({ action: "open" });
    await expect.element(page.getByText(/^Can be found for 15 min/)).toBeVisible();

    node.state = { ...findable, request };
    await expect.element(page.getByText("482 913")).toBeVisible();
    await expect
      .element(
        page.getByText("MacBook Pro (192.168.1.20) wants to add this computer to its account."),
      )
      .toBeVisible();
    expect(onAdding).toHaveBeenLastCalledWith(true);
    node.state = { ...findable, request: { ...request, state: "approving" } };
    await page.getByRole("button", { name: "Same code, add it" }).click();
    expect(act).toHaveBeenLastCalledWith({
      action: "answer",
      requestId: request.id,
      accept: true,
    });
    await expect
      .element(page.getByText("You agreed. Now choose Add device on MacBook Pro."))
      .toBeVisible();
  });

  it("takes a no", async () => {
    await show({ ...findable, request });
    node.state = findable;
    await page.getByRole("button", { name: "Not mine" }).click();
    expect(act).toHaveBeenLastCalledWith({
      action: "answer",
      requestId: request.id,
      accept: false,
    });
    await expect.element(page.getByText("482 913")).not.toBeInTheDocument();
  });

  it("keeps the switch while it is off, and is gone once the computer has an account", async () => {
    await show({ ...idle, availability: "off" });
    await expect
      .element(page.getByRole("switch", { name: "Can be found on the local network" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Let it be found" }))
      .not.toBeInTheDocument();
    await mounted?.unmount();
    await show({ ...idle, availability: "added" });
    await expect.element(page.getByRole("switch")).not.toBeInTheDocument();
  });
});
