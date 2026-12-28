import "../../index.css";

import type {
  DesktopBridge,
  DesktopWindowsFirewallAnswer,
  DesktopWindowsFirewallState,
} from "@ryco/contracts";
import { page } from "vite-plus/test/browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { AccountKeysMissingRow, WindowsFirewallRow } from "./WindowsSettingsRows";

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

describe("a PC that cannot hold an account's keys", () => {
  it("says why, and offers another look only when Windows did not answer", async () => {
    const onCheckAgain = vi.fn();
    mounted = await render(<AccountKeysMissingRow missing="no-tpm" onCheckAgain={onCheckAgain} />);
    await expect.element(page.getByText(/only in a TPM 2\.0 security chip/)).toBeVisible();
    expect(page.getByRole("button").query()).toBeNull();
    await mounted.rerender(
      <AccountKeysMissingRow missing="check-failed" onCheckAgain={onCheckAgain} />,
    );
    await page.getByRole("button", { name: "Check again" }).click();
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
    await mounted.rerender(
      <AccountKeysMissingRow missing={undefined} onCheckAgain={onCheckAgain} />,
    );
    expect(page.getByText("Ryco account").query()).toBeNull();
  });
});
