import { expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

const loader = vi.hoisted(() => ({ offline: true }));

vi.mock("../../lib/preloadableLazy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/preloadableLazy")>();
  return {
    ...actual,
    preloadableLazy: <P extends object>(load: () => Promise<React.ComponentType<P>>) =>
      actual.preloadableLazy(() =>
        loader.offline ? Promise.reject(new Error("Chunk unavailable")) : load(),
      ),
  };
});

// Keep the test independent of the attachment transport and sandbox.
vi.mock("./HtmlRenderFramePage", () => ({
  HtmlRenderFramePage: () => <div>Page loaded</div>,
}));

import { HtmlRenderFrame } from "./HtmlRenderFrame";

it("keeps the measured box and retries a failed renderer import in place", async () => {
  const htmlRender = { title: "Chart", height: 420 };
  const screen = await render(
    <HtmlRenderFrame
      environmentId={undefined}
      threadId={undefined}
      messageId={undefined}
      attachment={{
        id: "chart",
        type: "file",
        name: "Chart.html",
        mimeType: "text/html",
        sizeBytes: 64,
        htmlRender,
      }}
      htmlRender={htmlRender}
    />,
  );
  await expect.element(screen.getByText("Unable to load Chart")).toBeVisible();
  const box = document.querySelector<HTMLElement>("[data-html-render-frame]");
  expect(box?.style.height).toBe("420px");
  loader.offline = false;
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText("Page loaded")).toBeVisible();
  expect(document.querySelector("[data-html-render-frame]")).toBe(box);
  expect(box?.style.height).toBe("420px");
});
