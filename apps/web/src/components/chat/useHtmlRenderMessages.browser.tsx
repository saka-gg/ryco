import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { render } from "vitest-browser-react";

import { __resetHtmlRenderMessagesForTests, requestHtmlRenderMessage } from "./htmlRenderMessages";
import { useHtmlRenderMessages } from "./useHtmlRenderMessages";

const mocks = vi.hoisted(() => ({
  notifySurfaceLoadFailure: vi.fn<(surface: string, error: unknown) => void>(),
}));

vi.mock("../ui/surfaceLoadFailure", () => ({
  notifySurfaceLoadFailure: mocks.notifySurfaceLoadFailure,
}));

vi.mock("./chatViewLazySurfaces", async () => {
  const { preloadableLazy } = await import("../../lib/preloadableLazy");
  return {
    LazyHtmlRenderMessageConfirmation: preloadableLazy(async () => {
      throw new Error("chunk failed");
    }),
  };
});

const THREAD = "environment-local:thread-1";

function Thread(props: { readonly send: (text: string) => Promise<void> }) {
  return useHtmlRenderMessages(THREAD, props.send);
}

afterEach(() => {
  __resetHtmlRenderMessagesForTests();
});

describe("useHtmlRenderMessages", () => {
  it("cancels a page's message when its confirmation cannot load, and sends nothing", async () => {
    const send = vi.fn(async (_text: string) => undefined);
    await render(<Thread send={send} />);

    // Every ask is answered, so a failed load never leaves the page waiting.
    for (let ask = 1; ask <= 2; ask += 1) {
      await expect(
        requestHtmlRenderMessage({ threadKey: THREAD, title: "Plan", text: "B" }),
      ).rejects.toThrow();
      await vi.waitFor(() => expect(mocks.notifySurfaceLoadFailure).toHaveBeenCalledTimes(ask));
    }
    expect(send).not.toHaveBeenCalled();
  });
});
