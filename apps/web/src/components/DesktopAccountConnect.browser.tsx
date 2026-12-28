import "../index.css";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";
import { DesktopAccountConnect } from "./DesktopAccountConnect";

const state = vi.hoisted(() => ({ status: "signed-out" }));
const launchConfig = (hostedIdentitySupported: boolean, more: object = {}) =>
  vi.fn().mockResolvedValue({
    enabled: false,
    origin: "https://app.ryco.space",
    nodeName: null,
    allowFileSecretStore: false,
    fileSecretStoreFallbackSupported: true,
    hostedIdentitySupported,
    ...more,
  });
vi.mock("../platform/desktopWorkspace", () => ({ useDesktopWorkspaceState: () => state }));

let mounted: Awaited<ReturnType<typeof render>> | undefined;
const originalBridge = window.desktopBridge;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  state.status = "signed-out";
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: originalBridge });
});

describe("desktop account onboarding", () => {
  it("does not access credentials before the user chooses to connect", async () => {
    let resolve!: (state: { status: "unavailable" }) => void;
    const pending = new Promise<{ status: "unavailable" }>((finish) => {
      resolve = finish;
    });
    const connect = vi.fn(() => pending);
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: { connectHostedIdentity: connect, getHubLaunchConfig: launchConfig(true) },
    });
    mounted = await render(<DesktopAccountConnect />);
    expect(connect).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Connect Ryco account", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "Opening sign-in…" })).toBeDisabled();
    expect(connect).toHaveBeenCalledTimes(1);
    resolve({ status: "unavailable" });
    await expect
      .element(page.getByRole("status"))
      .toMatchTextContent("Account setup is temporarily unavailable");
    await expect
      .element(page.getByRole("button", { name: "Connect Ryco account", exact: true }))
      .toBeEnabled();
  });

  it("hides the sign-in prompt once the account is ready", async () => {
    state.status = "ready";
    const connect = vi.fn();
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: { connectHostedIdentity: connect, getHubLaunchConfig: launchConfig(true) },
    });
    mounted = await render(<DesktopAccountConnect />);
    expect(document.querySelector("button")).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });

  it("asks on a PC without a security chip first, then signs in with the same press", async () => {
    const connect = vi.fn(async () => ({ status: "signed-out" }));
    const setHubLaunchConfig = vi.fn(async () => ({ relaunching: false }));
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: {
        connectHostedIdentity: connect,
        getHubLaunchConfig: launchConfig(false, { hostedIdentityMissing: "no-tpm" }),
        setHubLaunchConfig,
      },
    });
    mounted = await render(<DesktopAccountConnect />);
    await page.getByRole("button", { name: "Connect Ryco account", exact: true }).click();
    expect(setHubLaunchConfig).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Continue to sign-in" }).click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
    expect(setHubLaunchConfig).toHaveBeenCalledExactlyOnceWith({ accountKeysWithoutChip: true });
    // Asked once: the next try goes straight to the browser.
    await page.getByRole("button", { name: "Connect Ryco account", exact: true }).click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    expect(setHubLaunchConfig).toHaveBeenCalledOnce();
  });

  it("hides the native sign-in prompt where account setup cannot run", async () => {
    const connect = vi.fn();
    const getHubLaunchConfig = launchConfig(false);
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: { connectHostedIdentity: connect, getHubLaunchConfig },
    });
    mounted = await render(<DesktopAccountConnect />);
    await vi.waitFor(() => expect(getHubLaunchConfig).toHaveBeenCalledOnce());
    expect(document.querySelector("button")).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });

  it("says why a signed-in computer stayed out of the account, and adds it with one press", async () => {
    state.status = "ready";
    const connect = vi.fn(async () => ({ status: "ready", computerJoined: true }));
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: {
        connectHostedIdentity: connect,
        getHubLaunchConfig: launchConfig(true),
        getHostedIdentityState: vi.fn(async () => ({
          status: "ready",
          computerProblem: "removed",
        })),
      },
    });
    mounted = await render(<DesktopAccountConnect />);
    await expect
      .element(page.getByRole("status"))
      .toMatchTextContent("This computer was removed from your account");
    await page.getByRole("button", { name: "Add this computer" }).click();
    expect(connect).toHaveBeenCalledOnce();
    // In the account now: nothing is left to say.
    await vi.waitFor(() => expect(document.querySelector("button")).toBeNull());
  });

  it("stays out of the way above the devices, until this computer is missing from the account", async () => {
    const connect = vi.fn(async () => ({ status: "ready", computerJoined: true }));
    let problem: string | undefined;
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: {
        connectHostedIdentity: connect,
        getHubLaunchConfig: launchConfig(true),
        getHostedIdentityState: vi.fn(async () => ({
          status: "ready",
          ...(problem === undefined ? {} : { computerProblem: problem }),
        })),
      },
    });
    // Signed out: the devices page is not where sign-in is offered.
    mounted = await render(<DesktopAccountConnect banner />);
    await vi.waitFor(() => expect(window.desktopBridge?.getHubLaunchConfig).toHaveBeenCalled());
    expect(document.querySelector("button")).toBeNull();
    await mounted.unmount();

    state.status = "ready";
    problem = "removed";
    mounted = await render(<DesktopAccountConnect banner />);
    await expect
      .element(page.getByRole("status"))
      .toMatchTextContent(
        "This computer is not in your account yetThis computer was removed from your account",
      );
    await page.getByRole("button", { name: "Add this computer" }).click();
    expect(connect).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(document.querySelector("button")).toBeNull());
  });

  it("restarts by itself when signing in turned on a connection the backend was started without", async () => {
    // "Turn off", a restart, then sign-in: main saved the enable, and only a
    // relaunch runs it. The computer joins by itself after it.
    const restartApp = vi.fn(async () => undefined);
    let restartRequired = false;
    const connect = vi.fn(async () => {
      restartRequired = true;
      state.status = "ready";
      return { status: "ready", computerProblem: "restart-needed" };
    });
    Object.defineProperty(window, "desktopBridge", {
      configurable: true,
      value: {
        connectHostedIdentity: connect,
        getHostedIdentityState: vi.fn(async () => ({
          status: "ready",
          computerProblem: "restart-needed",
        })),
        getHubLaunchConfig: vi.fn(async () => ({
          enabled: restartRequired,
          origin: "https://app.ryco.space",
          nodeName: null,
          allowFileSecretStore: false,
          fileSecretStoreFallbackSupported: true,
          hostedIdentitySupported: true,
          restartRequired,
        })),
        restartApp,
      },
    });
    mounted = await render(<DesktopAccountConnect />);
    await page.getByRole("button", { name: "Connect Ryco account", exact: true }).click();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
    // Whether agents are working is not known here, so the guard asks first.
    await page.getByRole("button", { name: "Restart now" }).click();
    await vi.waitFor(() => expect(restartApp).toHaveBeenCalledOnce());
  });
});
