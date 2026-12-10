import "../../index.css";

import { EnvironmentId, type SecretVariableResolution } from "@ryco/contracts";
import { page } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { SettingsTargetProvider, type SettingsTarget } from "../../settingsTarget";
import { SecretResolutionNotice } from "./SecretReferenceStatus";

/** A node the settings point at that has no connection in this test. */
const offlineNode: SettingsTarget = {
  environmentId: EnvironmentId.make("offline-node"),
  nodeLabel: "offline-node",
  serverConfig: null,
  primary: false,
  connected: false,
};

const mount = (resolution: SecretVariableResolution | undefined) =>
  render(
    <SettingsTargetProvider value={offlineNode}>
      <div data-testid="notice">
        <SecretResolutionNotice resolution={resolution} />
      </div>
    </SettingsTargetProvider>,
  );

describe("SecretResolutionNotice", () => {
  it("renders nothing without a reference being read", async () => {
    await mount(undefined);
    await expect.element(page.getByTestId("notice")).toBeEmptyDOMElement();
  });

  it("says which provider the node is waiting for, and offers a check", async () => {
    await mount({
      variable: "OPENAI_API_KEY",
      reference: "op://Work/OpenAI/key",
      state: "pending",
    });
    await expect
      .element(page.getByText("Waiting for 1Password on the node to read OPENAI_API_KEY."))
      .toBeVisible();
    await page.getByRole("button", { name: "Check", exact: true }).click();
    await expect.element(page.getByText("This node is not connected.")).toBeVisible();
  });

  it("shows why a reference did not resolve, and offers a retry", async () => {
    await mount({
      variable: "RYCO_FORGEJO_TOKEN",
      reference: "wincred://forgejo",
      state: "failed",
      failure: "notFound",
      message: "Windows Credential Manager has no credential named forgejo.",
    });
    await expect.element(page.getByText("Not found", { exact: true })).toBeVisible();
    await expect.element(page.getByText("RYCO_FORGEJO_TOKEN did not resolve.")).toBeVisible();
    await expect
      .element(page.getByText("Windows Credential Manager has no credential named forgejo."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  });
});
