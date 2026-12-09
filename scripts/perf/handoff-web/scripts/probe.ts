// Thread-open / switch / idle probe against a production Ryco server.
// Usage: bun probe.ts <repoRoot> <fixtureHome> <outJson> [--stacks]
import { cpSync, rmSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "__REPO__/node_modules/.bun/playwright@1.63.0/node_modules/playwright/index.js";

const [repoRoot, fixtureHome, outJson] = process.argv.slice(2);
const captureStacks = process.argv.includes("--stacks");
const idleMs = Number(process.env.IDLE_MS ?? 30000);
const { launchProductionServer, reserveLoopbackPort } = await import(
  path.join(repoRoot!, "scripts/perf/serverLifecycle.ts")
);
const { Database } = await import("bun:sqlite");

const home = mkdtempSync(path.join(os.tmpdir(), "a618-home-"));
cpSync(fixtureHome!, home, { recursive: true });
const db = new Database(path.join(home, "userdata/state.sqlite"));
const threads = db
  .query(
    `select t.thread_id as id, t.title as title, count(m.message_id) as n,
       (select message_id from projection_thread_messages m2 where m2.thread_id=t.thread_id order by m2.created_at desc, m2.rowid desc limit 1) as last
     from projection_threads t join projection_thread_messages m on m.thread_id=t.thread_id
     where t.archived_at is null and t.deleted_at is null group by t.thread_id order by n`,
  )
  .all() as { id: string; title: string; n: number; last: string }[];
db.close();
const short = threads.find((t) => t.n >= 6) ?? threads[0]!;
const long = threads.at(-1)!;
const long2 = threads.at(-2)!;
console.log("short", short.n, "long", long.n, "long2", long2.n);

const port = await reserveLoopbackPort();
const nodeBin = "/opt/homebrew/opt/node@24/bin/node";
const serverBin = path.join(repoRoot!, "apps/server/dist/bin.mjs");
const { spawn, execFileSync } = await import("node:child_process");
const env = { ...process.env, RYCO_HOME: home, RYCO_NO_BROWSER: "true", RYCO_TELEMETRY_ENABLED: "false", RYCO_HUB_CONNECTOR_ENABLED: "false", RYCO_PERF_PROFILE: "0", VITE_RYCO_PERF_PROFILE: "0" };
const child = spawn(nodeBin, [serverBin, "serve", "--host", "127.0.0.1", "--port", String(port), "--base-dir", home, "--no-browser"], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
let out = "";
child.stdout!.on("data", (d) => (out += d));
child.stderr!.on("data", (d) => (out += d));
const t0 = Date.now();
while (!out.includes("Ryco server is ready")) {
  if (Date.now() - t0 > 600000) throw new Error("server not ready\n" + out.slice(-3000));
  await new Promise((r) => setTimeout(r, 250));
}
const pairOut = execFileSync(nodeBin, [serverBin, "auth", "pairing", "create", "--base-url", `http://127.0.0.1:${port}`, "--base-dir", home], { env }).toString();
const pairingUrl = /Pair URL:\s+(\S+)/.exec(pairOut)![1]!;
const server = { pairingUrl, stop: async () => { try { process.kill(-child.pid!, "SIGTERM"); } catch {} await new Promise((r) => setTimeout(r, 1500)); } };
console.log("server ready in", Date.now() - t0, "ms");
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();

await page.addInitScript(
  ({ captureStacks }) => {
    const S: any = { phase: "boot", ph: {}, captureStacks };
    (globalThis as any).__probe = S;
    const P = () => (S.ph[S.phase] ??= { commits: 0, fibers: 0, maxFibers: 0, timeoutFires: 0, intervalFires: 0, rafFires: 0, keys: {}, longTasks: 0, longTaskMs: 0, names: {} });
    const keyOf = () => {
      if (!S.captureStacks) return "";
      const lines = (new Error().stack ?? "").split("\n").slice(3, 7).map((s) => s.trim().replace(/^at /, ""));
      return lines.join(" < ");
    };
    const bump = (kind: string, k: string) => {
      if (!S.captureStacks) return;
      const m = P().keys;
      const kk = kind + " " + k;
      m[kk] = (m[kk] ?? 0) + 1;
    };
    const oST = globalThis.setTimeout;
    (globalThis as any).setTimeout = function (fn: any, ms?: number, ...a: any[]) {
      if (typeof fn !== "function") return oST(fn, ms, ...a);
      const k = keyOf() + ` [${ms ?? 0}ms]`;
      return oST(function (this: any, ...x: any[]) {
        if (!S.self) { P().timeoutFires++; bump("timeout", k); }
        return fn.apply(this, x);
      }, ms, ...a);
    };
    const oSI = globalThis.setInterval;
    (globalThis as any).setInterval = function (fn: any, ms?: number, ...a: any[]) {
      if (typeof fn !== "function") return oSI(fn, ms, ...a);
      const k = keyOf() + ` [${ms ?? 0}ms]`;
      return oSI(function (this: any, ...x: any[]) {
        P().intervalFires++; bump("interval", k);
        return fn.apply(this, x);
      }, ms, ...a);
    };
    const oRAF = globalThis.requestAnimationFrame;
    (globalThis as any).requestAnimationFrame = function (fn: any) {
      const k = keyOf();
      const self = S.self;
      return oRAF.call(globalThis, (t: number) => {
        if (!self) { P().rafFires++; bump("raf", k); }
        return fn(t);
      });
    };
    let forced: "visible" | "hidden" = "visible";
    Object.defineProperty(document, "hidden", { configurable: true, get: () => forced === "hidden" });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => forced });
    S.setVisibility = (v: "visible" | "hidden") => { forced = v; document.dispatchEvent(new Event("visibilitychange")); };
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) { const p = P(); p.longTasks++; p.longTaskMs += e.duration; }
      }).observe({ type: "longtask", buffered: false });
    } catch {}
    const isComp = (t: number) => t === 0 || t === 1 || t === 11 || t === 14 || t === 15;
    (globalThis as any).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      isDisabled: false,
      renderers: new Map(),
      inject() { return 1; },
      checkDCE() {},
      onScheduleFiberRoot() {},
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      onCommitFiberRoot(_id: number, root: any) {
        const p = P();
        p.commits++;
        let n = 0;
        const stack: any[] = [root.current];
        while (stack.length) {
          const f = stack.pop();
          if (isComp(f.tag) && (f.flags & 1) !== 0) {
            n++;
            if (S.captureStacks) {
              const name = f.type?.displayName || f.type?.name || f.type?.type?.displayName || f.type?.type?.name || f.type?.render?.name || "?";
              p.names[name] = (p.names[name] ?? 0) + 1;
            }
          }
          const alt = f.alternate;
          if (f.child && !(alt && alt.child === f.child)) {
            for (let c = f.child; c; c = c.sibling) stack.push(c);
          }
        }
        p.fibers += n;
        if (n > p.maxFibers) p.maxFibers = n;
      },
    };
  },
  { captureStacks },
);

type Net = { wsRx: number; wsRxBytes: number; wsTx: number; wsTxBytes: number; http: number; httpBytes: number; rpcMethods: Record<string, number> };
const net: Record<string, Net> = {};
let phase = "boot";
const N = () => (net[phase] ??= { wsRx: 0, wsRxBytes: 0, wsTx: 0, wsTxBytes: 0, http: 0, httpBytes: 0, rpcMethods: {} });
page.on("websocket", (ws) => {
  ws.on("framereceived", (f) => { const n = N(); n.wsRx++; n.wsRxBytes += typeof f.payload === "string" ? Buffer.byteLength(f.payload) : f.payload.length; });
  ws.on("framesent", (f) => {
    const n = N(); n.wsTx++;
    const s = typeof f.payload === "string" ? f.payload : f.payload.toString("utf8");
    n.wsTxBytes += Buffer.byteLength(s);
    const m = /"tag":"([^"]+)"/.exec(s) ?? /"method":"([^"]+)"/.exec(s);
    const key = m?.[1] ?? (s.length < 40 ? s : s.slice(0, 40));
    n.rpcMethods[key] = (n.rpcMethods[key] ?? 0) + 1;
    if (key === "orchestration.subscribeThreadWindow" || key === "orchestration.getThreadHistoryPage") {
      const tid = /"threadId":"([^"]+)"/.exec(s)?.[1] ?? "?";
      const lim = /"(?:limit|messageLimit)":(\d+)/.exec(s)?.[1] ?? "";
      ((n as any).windows ??= []).push(`${key.split(".")[1]}:${tid}${lim ? ":" + lim : ""}`);
    }
  });
});
page.on("response", async (r) => {
  const n = N(); n.http++;
  try { const h = await r.headerValue("content-length"); n.httpBytes += Number(h ?? 0); } catch {}
});

async function setPhase(p: string) {
  phase = p;
  await page.evaluate((p) => { (globalThis as any).__probe.phase = p; }, p);
}

const results: any = { short: { id: short.id, n: short.n }, long: { id: long.id, n: long.n }, long2: { id: long2.id, n: long2.n }, phases: {} };

await page.goto(server.pairingUrl);
try {
  await page.getByText("Settled", { exact: false }).first().waitFor({ timeout: 120000 });
  await page.getByText("Settled", { exact: false }).first().click();
  await page.waitForSelector("[data-testid^='thread-row-'], [data-testid='inbox-thread-row']", { timeout: 120000 });
} catch (error) {
  await page.screenshot({ path: "/tmp/a618perf/shot.png" });
  console.log("URL", page.url().replace(/#.*/, ""), "TEXT", (await page.evaluate(() => document.body.innerText)).slice(0, 800));
  await browser.close(); await server.stop(); throw error;
}
await page.waitForTimeout(4000);

async function openThread(label: string, t: { id: string; last: string; title: string }) {
  await setPhase(label);
  const ms = await page.evaluate(async ({ id, last, title }) => {
    const S = (globalThis as any).__probe;
    let el: HTMLElement | null = document.querySelector(`[data-testid="thread-row-${id}"]`);
    if (!el) {
      for (const row of document.querySelectorAll<HTMLElement>("[data-testid='inbox-thread-row']")) {
        if (row.textContent?.includes(title)) { el = row; break; }
      }
    }
    const t0 = performance.now();
    if (el) {
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
      el.click();
    } else {
      S.noRow = (S.noRow ?? 0) + 1;
      const parts = location.pathname.split("/").filter(Boolean);
      const envId = parts[0];
      history.pushState({}, "", `/${envId}/${id}`);
      dispatchEvent(new PopStateEvent("popstate"));
    }
    return await new Promise<{ visible: number; frames: number; via: string }>((resolve) => {
      let frames = 0;
      const tick = () => {
        S.self = true;
        frames++;
        const row = document.querySelector<HTMLElement>(`[data-message-id="${last}"]`);
        let visible = false;
        if (row) {
          const r = row.getBoundingClientRect();
          visible = r.height > 0 && r.bottom > 0 && r.top < innerHeight;
          for (let p: HTMLElement | null = row; p && visible; p = p.parentElement) {
            const cs = getComputedStyle(p);
            if (cs.opacity === "0" || cs.visibility === "hidden" || cs.display === "none") visible = false;
          }
        }
        if (visible || performance.now() - t0 > 30000) {
          S.self = false;
          resolve({ visible: visible ? performance.now() - t0 : -1, frames, via: el ? "row" : "history" });
          return;
        }
        requestAnimationFrame(tick);
        S.self = false;
      };
      requestAnimationFrame(tick);
    });
  }, t);
  await page.waitForTimeout(3000);
  return ms;
}

const lastOf = (t: any) => t;
results.phases.openShort = { timing: await openThread("openShort", short) };
results.phases.openLong = { timing: await openThread("openLong", long) };
results.phases.backShort = { timing: await openThread("backShort", short) };
results.phases.backLong = { timing: await openThread("backLong", long) };
results.phases.openLong2 = { timing: await openThread("openLong2", long2) };
await page.evaluate(() => { (globalThis as any).__probe.captureStacks = true; });
await setPhase("idleVisible");
await page.waitForTimeout(idleMs);
await setPhase("idleHidden");
await page.evaluate(() => (globalThis as any).__probe.setVisibility("hidden"));
await page.waitForTimeout(idleMs);
await page.evaluate(() => (globalThis as any).__probe.setVisibility("visible"));
await setPhase("end");

const probe = await page.evaluate(() => {
  const S = (globalThis as any).__probe;
  return { ph: S.ph, noRow: S.noRow ?? 0 };
});
for (const [k, v] of Object.entries(probe.ph) as any) {
  results.phases[k] = { ...(results.phases[k] ?? {}), ...v, net: net[k] };
}
results.noRow = probe.noRow;
results.dom = await page.evaluate(() => ({ nodes: document.getElementsByTagName("*").length, rows: document.querySelectorAll("[data-timeline-row-id]").length }));
writeFileSync(outJson!, JSON.stringify(results, null, 2));
await browser.close();
await server.stop();
rmSync(home, { recursive: true, force: true });
console.log("done", outJson);
