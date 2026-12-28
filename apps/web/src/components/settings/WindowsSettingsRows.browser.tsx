import "../../index.css";

import type {
  DesktopBridge,
  DesktopWindowsFirewallAnswer,
  DesktopWindowsFirewallState,
} from "@ryco/contracts";
import type { ComponentProps } from "react";
import { page } from "vite-plus/test/browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { AccountKeysMissingRow, WindowsFirewallRow, WithoutChipRow } from "./WindowsSettingsRows";

const pc = { state: "closed" as DesktopWindowsFirewallState };
const allow = vi.fn<() => Promise<DesktopWindowsFirewallAnswer>>();
const openNetworkSettings = vi.fn(async () => undefined);
let mounted: Awaited<ReturnType<typeof render>> | null = null;

const show = async (state: DesktopWindowsFirewallState) => {
  pc.state = state;
  const bridge: Partial<DesktopBridge> = {
    windowsFirewall: { state: async () => pc.state, allow, openNetworkSettings },
  };
  window.desktopBridge = bridge as DesktopBridge;
  mounted = await render(<WindowsFirewallRow />);
};
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  allow.mockReset();
  openNetworkSettings.mockClear();
  delete window.desktopBridge;
});

const allowButton = () => page.getByRole("button", { name: "Allow in Windows Firewall" });

describe("Windows Firewall in the settings", () => {
  it("asks Windows only after the press, and shows what Windows then says", async () => {
    await show("closed");
    await expect.element(page.getByText("Blocked", { exact: true })).toBeVisible();
    expect(allow).not.toHaveBeenCalled();

    allow.mockResolvedValue("open");
    await allowButton().click();
    await expect.element(page.getByText("Allowed", { exact: true })).toBeVisible();
    await expect.element(allowButton()).not.toBeInTheDocument();
    expect(allow).toHaveBeenCalledTimes(1);
  });

  it("says that nothing changed when nobody approved, and lets the person try again", async () => {
    await show("closed");
    allow.mockResolvedValueOnce("declined").mockResolvedValueOnce("closed");
    await allowButton().click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Nothing was changed: Windows did not get an administrator’s approval.");
    await expect.element(allowButton()).toBeEnabled();
    await allowButton().click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Windows did not take the rule. Your other devices are still kept out.");
  });

  it("sends the person to Windows for a public network, and looks again when they are back", async () => {
    await show("public-network");
    await page.getByRole("button", { name: "Open network settings" }).click();
    expect(openNetworkSettings).toHaveBeenCalledTimes(1);
    expect(allow).not.toHaveBeenCalled();
    pc.state = "closed";
    window.dispatchEvent(new Event("focus"));
    await expect.element(allowButton()).toBeVisible();
  });

  it("offers no button it cannot keep, and is not there on other systems", async () => {
    await show("managed");
    await expect.element(page.getByText("Blocked by Windows")).toBeVisible();
    expect(page.getByRole("button").query()).toBeNull();
    await mounted?.unmount();
    delete window.desktopBridge;
    mounted = await render(<WindowsFirewallRow />);
    expect(page.getByText("Windows Firewall").query()).toBeNull();
  });
});

describe("signing in on a PC without a security chip", () => {
  const row = (props: Partial<ComponentProps<typeof AccountKeysMissingRow>>) => (
    <AccountKeysMissingRow
      missing="no-tpm"
      pending={false}
      failed={false}
      onCheckAgain={() => undefined}
      onSignIn={() => undefined}
      {...props}
    />
  );

  it("asks once whether Windows may keep the keys, and signs in only after a yes", async () => {
    const onSignIn = vi.fn();
    mounted = await render(row({ onSignIn }));
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByText(/could copy them and use your account/)).toBeVisible();
    await expect.element(dialog.getByText(/Intel PTT/)).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(onSignIn).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await dialog.getByRole("button", { name: "Continue to sign-in" }).click();
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it("offers another look when Windows did not answer, and is not there elsewhere", async () => {
    const onCheckAgain = vi.fn();
    mounted = await render(row({ missing: "check-failed", onCheckAgain }));
    await page.getByRole("button", { name: "Check again" }).click();
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
    await mounted.rerender(row({ missing: undefined }));
    expect(page.getByText("Ryco account").query()).toBeNull();
  });

  it("deletes the keys only after a yes that says the chats stay", async () => {
    const onEnd = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error("no"));
    onEnd.mockResolvedValue(undefined);
    mounted = await render(<WithoutChipRow state="allowed" onEnd={onEnd} />);
    await page.getByRole("button", { name: "Delete keys" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog.getByText(/Your chats stay/)).toBeVisible();
    expect(onEnd).not.toHaveBeenCalled();
    await dialog.getByRole("button", { name: "Delete keys" }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The keys were not deleted. Try again.");
  });

  it("offers the chip once the PC has one", async () => {
    mounted = await render(<WithoutChipRow state="chip-available" onEnd={async () => undefined} />);
    await expect.element(page.getByText(/has a security chip now/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Use the chip" })).toBeVisible();
    await mounted.rerender(<WithoutChipRow state={undefined} onEnd={async () => undefined} />);
    expect(page.getByRole("button").query()).toBeNull();
  });
});
