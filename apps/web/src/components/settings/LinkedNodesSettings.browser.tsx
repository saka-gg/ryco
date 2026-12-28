import "../../index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import { LinkedNodesSettings } from "./LinkedNodesSettings";

const { list, register, hold, remove } = vi.hoisted(() => ({
  list: vi.fn(),
  register: vi.fn(),
  hold: vi.fn(),
  remove: vi.fn(),
}));

const demand = vi.hoisted(() => ({
  cold: false,
  release: vi.fn(),
  retain: vi.fn(() => demand.release),
}));
vi.mock("../../platform/desktopWorkspace", async (original) => ({
  ...(await original<typeof import("../../platform/desktopWorkspace")>()),
  retainDesktopWorkspaceInteractiveScope: demand.retain,
}));

vi.mock("./useLinkableNodes", () => ({
  linkableNodeReason: () => null,
  hubRegistrationText: () => "Registration",
  useLinkableNodes: () =>
    ["Laptop", "Mini"].map((label) => ({
      label,
      key: "route-" + label,
      environmentId: demand.cold && label === "Mini" ? "hub-Mini" : label,
      needsConnection: demand.cold && label === "Mini",
      hubEnvironmentId: "hub-" + label,
      unavailable: null,
      entry: {
        label,
        environmentId: "route-" + label,
        platformOs: "darwin",
        presence: "online",
        canMutate: true,
        transport: "relay",
        projectCopySupport: "yes",
      },
    })),
}));
vi.mock("../../environments/nodeLinksAccess", () => ({
  listNodeLinks: list,
  holdNodeForLinks: hold,
  readNodeAddresses: () => [],
  readHubLinkRegistrar: () => register,
  withNodeLinks: async (
    key: string,
    run: (api: { remove: (input: unknown) => unknown }) => Promise<unknown>,
  ) => run({ remove: (input: unknown) => remove(key, input) }),
}));

const link = {
  linkId: "link_aaaaaaaaaaaaaaaaaaaa",
  role: "viewer",
  agentWrites: "ask",
  transports: ["hub"],
  peerEnvironmentId: "Mini",
  peerLabel: "Mini",
};
const grant = {
  linkId: link.linkId,
  role: link.role,
  peerEnvironmentId: "Laptop",
  peerLabel: "Laptop",
};

it("loads an idle device on request and recognizes a grant made using a Hub alias", async () => {
  demand.cold = true;
  list
    .mockClear()
    .mockImplementation(async (key: string) =>
      key === "route-Laptop"
        ? { outbound: [link], inbound: [] }
        : { outbound: [], inbound: [{ ...grant, peerEnvironmentId: "hub-Laptop" }] },
    );
  const view = await render(<LinkedNodesSettings />);
  await expect.element(view.getByText("Laptop can act on Mini")).toBeVisible();
  expect(list).toHaveBeenCalledExactlyOnceWith("route-Laptop");
  expect(demand.retain).not.toHaveBeenCalled();
  await view.getByRole("button", { name: "Load links" }).click();
  expect(demand.retain).toHaveBeenCalledExactlyOnceWith("route-Mini");
  demand.cold = false;
  await view.rerender(<LinkedNodesSettings />);
  await vi.waitFor(() => expect(list).toHaveBeenCalledWith("route-Mini"));
  await expect.element(view.getByText("Laptop can act on Mini")).toBeVisible();
  expect(view.container.querySelectorAll("li")).toHaveLength(1);
  expect(view.getByText("Relink…").query()).toBeNull();
  expect(demand.release).not.toHaveBeenCalled();
  await view.unmount();
  expect(demand.release).toHaveBeenCalledOnce();
});

it("shows a direction once and revokes the matching grant before forgetting the link", async () => {
  list.mockImplementation(async (key: string) =>
    key === "route-Laptop" ? { outbound: [link], inbound: [] } : { outbound: [], inbound: [grant] },
  );
  remove.mockResolvedValue({ removed: true });
  await page.viewport(1200, 900);
  const view = await render(<LinkedNodesSettings />);
  await expect.element(view.getByText("Laptop can act on Mini")).toBeVisible();
  expect(view.container.querySelectorAll("li")).toHaveLength(1);
  await view.getByRole("button", { name: "Remove" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog.getByText(/removes the link from both devices/)).toBeVisible();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await vi.waitFor(() =>
    expect(remove.mock.calls).toEqual([
      ["route-Mini", { linkId: link.linkId, direction: "inbound" }],
      ["route-Laptop", { linkId: link.linkId, direction: "outbound" }],
    ]),
  );
  await view.unmount();
});

it("repairs only the missing direction and retries registration without replacing the new link", async () => {
  list.mockImplementation(async (key: string) => ({
    outbound: key === "route-Laptop" ? [link] : [],
    inbound: [],
  }));
  const prepareInbound = vi.fn(async (input: { linkId: string }) => ({
    linkId: input.linkId,
    environmentId: "Mini",
    label: "Mini",
    role: "viewer",
    endpoints: [],
  }));
  const addOutbound = vi.fn(async (input: { invite: { linkId: string } }) => ({
    ...link,
    linkId: input.invite.linkId,
  }));
  hold.mockImplementation(async (key: string) => ({
    environmentId: key === "route-Laptop" ? "Laptop" : "Mini",
    api: { prepareInbound, addOutbound },
    release: vi.fn(),
  }));
  register.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({});
  await page.viewport(1200, 900);
  const view = await render(<LinkedNodesSettings />);
  await view.getByRole("button", { name: "Relink…" }).click();
  const dialog = page.getByRole("dialog");
  await vi.waitFor(() =>
    expect(
      document.querySelector('[aria-label="Both directions"]')?.getAttribute("aria-checked"),
    ).toBe("false"),
  );
  expect(prepareInbound).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Link", exact: true }).click();
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect.element(dialog.getByText(/The devices are linked/)).toBeVisible();
  expect(prepareInbound).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ role: "viewer", peerEnvironmentId: "Laptop" }),
  );
  expect(addOutbound).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ agentWrites: "ask" }),
  );
  expect(register).toHaveBeenCalledTimes(2);
  expect(register.mock.calls[0]).toEqual(register.mock.calls[1]);
  await view.unmount();
});

it("releases both holds without linking if a known route now names another device", async () => {
  const release = vi.fn();
  const prepareInbound = vi.fn();
  list.mockResolvedValue({ outbound: [], inbound: [] });
  hold.mockImplementation(async (key: string) => ({
    environmentId: key === "route-Laptop" ? "replacement" : "Mini",
    api: { prepareInbound },
    release,
  }));
  const view = await render(<LinkedNodesSettings />);
  await view.getByRole("button", { name: "Link devices…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Link", exact: true }).click();
  await expect.element(dialog.getByText(/device changed its identity/)).toBeVisible();
  expect(release).toHaveBeenCalledTimes(2);
  expect(prepareInbound).not.toHaveBeenCalled();
  await view.unmount();
});

it("uses the acquired server id for an idle Hub route and leaves the route id for registration", async () => {
  demand.cold = true;
  list.mockResolvedValue({ outbound: [], inbound: [] });
  const prepareInbound = vi.fn(async (input: { linkId: string }) => ({
    linkId: input.linkId,
    role: "operator",
    endpoints: [],
  }));
  const addOutbound = vi.fn(async (input: { invite: { linkId: string } }) => ({
    ...link,
    linkId: input.invite.linkId,
  }));
  hold.mockImplementation(async (key: string) => ({
    environmentId: key === "route-Laptop" ? "Laptop" : "own-mini",
    api: { prepareInbound, addOutbound },
    release: vi.fn(),
  }));
  register.mockClear().mockResolvedValue({});
  const view = await render(<LinkedNodesSettings />);
  await view.getByRole("button", { name: "Link devices…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Link", exact: true }).click();
  await expect.element(dialog.getByText(/The devices are linked/)).toBeVisible();
  expect(prepareInbound).toHaveBeenCalledWith(
    expect.objectContaining({ peerEnvironmentId: "own-mini" }),
  );
  expect(register).toHaveBeenCalledWith(
    expect.objectContaining({
      sourceEnvironmentId: "hub-Mini",
      targetEnvironmentId: "hub-Laptop",
    }),
  );
  await view.unmount();
  demand.cold = false;
});
