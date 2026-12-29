/**
 * Load every route of the built site directly, desktop with motion on and phone-width with reduced
 * motion, scroll through it, and fail on console errors, a broken route, sideways overflow or an
 * in-page link without a target. Run `bun run build` first.
 *
 * Nothing leaves the machine: the GitHub release lookup gets a fixed answer and every other
 * external request (web fonts) an empty one.
 */
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { preview } from "vite";

const ROUTES = process.env.ROUTES ? process.env.ROUTES.split(",") : ["/", "/changelog"];
const VIEWS = [
  { name: "desktop", viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" },
  { name: "small phone", viewport: { width: 320, height: 640 }, reducedMotion: "reduce" },
  { name: "phone", viewport: { width: 390, height: 844 }, reducedMotion: "reduce" },
];
const RELEASE = {
  tag_name: "v0.0.0",
  assets: ["arm64.dmg", "x64.exe", "arm64.exe", "x86_64.AppImage", "arm64.AppImage"].map(
    (suffix) => ({
      name: `Ryco-0.0.0-${suffix}`,
      browser_download_url: `https://example.invalid/Ryco-0.0.0-${suffix}`,
    }),
  ),
};

/** Port 0 takes a free port, so another preview server is never checked by mistake. */
const server = await preview({
  root: fileURLToPath(new URL("..", import.meta.url)),
  // A static host has no SPA fallback: a missing route or asset must be a 404 here too.
  appType: "mpa",
  logLevel: "warn",
  preview: { host: "127.0.0.1", port: 0, open: false },
});
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
let browser;

async function check(context, route) {
  const problems = [];
  const page = await context.newPage();
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(`uncaught: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 400) problems.push(`HTTP ${response.status()} ${response.url()}`);
  });
  try {
    // The directory index, where a static host redirects `/changelog`.
    const url = `${base}${route.replace(/\/?$/u, "/")}`;
    const response = await page.goto(url, { waitUntil: "networkidle" });
    if (!response?.ok()) return problems;
    await page.locator("h1").first().waitFor({ timeout: 10_000 });
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += window.innerHeight) {
        window.scrollTo(0, y);
        await new Promise((done) => setTimeout(done, 50));
      }
    });
    await page.waitForTimeout(600);
    problems.push(
      ...(await page.evaluate(() => {
        // The page clips sideways overflow, which hides it from scrollWidth and cuts the content off.
        for (const element of [document.documentElement, document.body]) {
          element.style.setProperty("overflow-x", "visible", "important");
        }
        const { scrollWidth, clientWidth } = document.documentElement;
        const found =
          scrollWidth > clientWidth ? [`overflow: ${scrollWidth}px wide in ${clientWidth}px`] : [];
        for (const link of document.querySelectorAll('a[href^="#"]')) {
          const id = link.getAttribute("href").slice(1);
          if (id !== "top" && !document.getElementById(id)) found.push(`no target for #${id}`);
        }
        return found;
      })),
    );
  } catch (error) {
    problems.push(error.message.split("\n")[0]);
  } finally {
    await page.close();
  }
  return problems;
}

try {
  browser = await chromium.launch();
  let total = 0;
  for (const { name, ...options } of VIEWS) {
    const context = await browser.newContext(options);
    await context.route(
      (url) => url.origin !== base,
      (route) =>
        route.request().url().startsWith("https://api.github.com/")
          ? route.fulfill({ json: RELEASE, headers: { "access-control-allow-origin": "*" } })
          : route.fulfill({ status: 200, body: "" }),
    );
    for (const route of ROUTES) {
      const problems = await check(context, route);
      total += problems.length;
      console.log(`${name} ${route}: ${problems.length ? `${problems.length} problem(s)` : "ok"}`);
      for (const problem of problems.slice(0, 8)) console.log(`  ${problem.slice(0, 200)}`);
    }
    await context.close();
  }
  if (total > 0) process.exitCode = 1;
} finally {
  await browser?.close();
  await server.close();
}
