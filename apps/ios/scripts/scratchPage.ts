/**
 * The web server an agent on a scratch node starts: a page to look at, scroll, type into and
 * answer, which writes down what a visitor did.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as path from "node:path";

export const scratchPageLog = (root: string) => path.join(root, "page.jsonl");

const page = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { font: 17px/1.5 system-ui; margin: 0; color: #2b2118; background: #fbf6ef; }
  header { background: #7c4a21; color: #fff; padding: 28px 20px; }
  h1 { margin: 0; font-size: 28px; }
  main { padding: 20px; }
  input, button { font: inherit; display: block; width: 100%; box-sizing: border-box;
    padding: 14px; margin: 0 0 14px; border-radius: 12px; border: 1px solid #cdb9a3; }
  button { background: #7c4a21; color: #fff; border: 0; }
  a { color: #7c4a21; }
  li { padding: 12px 0; border-bottom: 1px solid #e8dccd; }
</style></head>
<body><header><h1>${title}</h1></header><main>${body}</main>
<script>
  const tell = (event) => fetch("/event", { method: "POST", body: JSON.stringify(event) });
  tell({ kind: "open", path: location.pathname, width: innerWidth, height: innerHeight });
  addEventListener("scrollend", () => tell({ kind: "scroll", y: Math.round(scrollY) }));
  document.querySelector("form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    tell({ kind: "order", name: event.target.elements.name.value });
    document.querySelector("#thanks").textContent = "Thank you!";
  });
  document.querySelector("#ask")?.addEventListener("click", () => {
    tell({ kind: "answer", answer: confirm("Close the café for today?") });
  });
</script></body></html>`;

const HOME = page(
  "Corner Café",
  `<form><input name="name" placeholder="Your name" autocomplete="off"><button>Order</button></form>
<p id="thanks"></p><button id="ask" type="button">Close</button><p><a href="/menu">Today's menu</a></p>
<ul>${Array.from({ length: 40 }, (_, index) => `<li>Coffee number ${index + 1}</li>`).join("")}</ul>`,
);
const MENU = page("Today's menu", `<p>Flat white, cortado, tea.</p><p><a href="/">Back</a></p>`);

if (import.meta.main) {
  const log = process.argv[2]!;
  const server = http.createServer((request, response) => {
    if (request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        fs.appendFileSync(log, `${body}\n`);
        response.end();
      });
      return;
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(request.url === "/menu" ? MENU : HOME);
  });
  // Nobody else ends it: it goes with the node's folder.
  setInterval(() => {
    if (!fs.existsSync(path.dirname(log))) process.exit(0);
  }, 2_000);
  server.listen(0, "127.0.0.1", () => {
    process.stdout.write(`${(server.address() as net.AddressInfo).port}\n`);
  });
}
