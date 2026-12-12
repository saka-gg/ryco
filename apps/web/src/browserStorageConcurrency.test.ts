import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

declare const storageHarness: typeof import("../test/browserStorageHarness");

// A single renderer cannot expose stale localStorage replicas across Chromium
// processes. Build only the two stores, with no server, user profile or network.
async function bundleStores() {
  const { build } = await import("vite");
  const result = await build({
    configFile: false,
    envFile: false,
    logLevel: "error",
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.VITE_RYCO_CLIENT_MODE": '"standard"',
    },
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(new URL("../test/browserStorageHarness.ts", import.meta.url)),
        name: "storageHarness",
        formats: ["iife"],
      },
    },
  });
  const output = Array.isArray(result) ? result[0] : result;
  const code =
    output && "output" in output && output.output.find((entry) => entry.type === "chunk")?.code;
  if (!code) throw new Error("Missing browser storage test bundle");
  return code;
}

it.runIf(process.env.RYCO_TEST_BROWSER_STORAGE === "1")(
  "converges on review edits and single-consumer stash takes across five Chromium tabs",
  async () => {
    const { chromium } = await import("playwright");
    const code = await bundleStores();
    const browser = await chromium.launch();
    try {
      // HTTPS enables Web Locks. Non-loopback HTTP forces the IndexedDB fallback.
      for (const protocol of ["https", "http"]) {
        const context = await browser.newContext();
        await context.route("**/*", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: "<!doctype html><title>Storage test</title>",
          }),
        );
        const pages = await Promise.all(
          Array.from({ length: 5 }, async () => {
            const page = await context.newPage();
            await page.goto(`${protocol}://ryco.test/`);
            await page.addScriptTag({ content: code });
            expect(await page.evaluate(() => Boolean(navigator.locks))).toBe(protocol === "https");
            return page;
          }),
        );

        for (let round = 0; round < 10; round += 1) {
          const summaries = pages.map((_, i) => `review-${round}-${i}`);
          const ids = Array.from({ length: 20 }, (_, i) => `prompt-${round}-${i}`).toSorted();
          const writes = await Promise.all(
            pages.map((page, i) =>
              page.evaluate(
                ({ number, summary, prompts }) => {
                  storageHarness.editReview(number, summary);
                  return Promise.all(prompts.map((id) => storageHarness.push(id)));
                },
                { number: i + 1, summary: summaries[i]!, prompts: ids.slice(i * 4, i * 4 + 4) },
              ),
            ),
          );
          expect(
            writes.flat().every((write) => write.written && write.durable && !write.evicted),
          ).toBe(true);
          await Promise.all(
            pages.map((page) =>
              expect
                .poll(
                  () =>
                    page.evaluate(() => ({
                      summaries: storageHarness.reviewSummaries(),
                      ids: storageHarness.ids(),
                    })),
                  { timeout: 5000 },
                )
                .toEqual({ summaries, ids }),
            ),
          );

          // Each page races to take every entry. No ID may be lost or taken twice.
          const taken = await Promise.all(
            pages.map((page) => page.evaluate((ids) => storageHarness.takeAll(ids), ids)),
          );
          expect(taken.flat().toSorted()).toEqual(ids);
          await Promise.all(
            pages.map((page) =>
              expect
                .poll(() => page.evaluate(() => storageHarness.ids()), { timeout: 5000 })
                .toEqual([]),
            ),
          );
        }
        await context.close();
      }
    } finally {
      await browser.close();
    }
  },
  120_000,
);
