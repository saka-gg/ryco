/**
 * The guest page, served by the node itself at `/guest`: one self-contained
 * document, deliberately outside the web app. It never loads the owner's
 * runtime, connection catalog, settings or service worker, and it speaks only
 * the guest routes (`GUEST_HTTP_ROUTES`).
 *
 * Its script and style are inline and pinned by hash in a strict CSP; every
 * piece of thread text is written with `textContent`, so nothing a message
 * contains is ever parsed as HTML.
 *
 * @module guestShare/guestPage
 */
import { createHash } from "node:crypto";

const STYLE = `
:root { color-scheme: light dark; --bg:#fbfbfa; --fg:#1d1d1b; --muted:#6b6b66; --card:#ffffff; --border:#e4e4df; --accent:#2f6feb; --warn:#a15c00; --bad:#b42318; }
@media (prefers-color-scheme: dark) { :root { --bg:#151514; --fg:#ececea; --muted:#9a9a94; --card:#1e1e1c; --border:#2e2e2b; --accent:#6d9eff; --warn:#e0a14a; --bad:#f07167; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 16px; display:flex; flex-direction:column; min-height:100vh; }
header { display:flex; align-items:baseline; gap:12px; flex-wrap:wrap; border-bottom:1px solid var(--border); padding-bottom:12px; }
h1 { font-size:18px; margin:0; flex:1; overflow-wrap:anywhere; }
.meta { color:var(--muted); font-size:13px; }
.badge { font-size:12px; padding:2px 8px; border-radius:999px; border:1px solid var(--border); color:var(--muted); }
.badge.working { color:var(--accent); border-color:var(--accent); }
#timeline { flex:1; display:flex; flex-direction:column; gap:10px; padding:16px 0; }
.msg { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:10px 12px; white-space:pre-wrap; overflow-wrap:anywhere; }
.msg.user { align-self:flex-end; max-width:85%; }
.msg .who { display:block; font-size:12px; color:var(--muted); margin-bottom:4px; white-space:normal; }
.note { color:var(--muted); font-size:13px; text-align:center; }
.proposal { align-self:flex-end; max-width:85%; border:1px dashed var(--border); border-radius:10px; padding:10px 12px; white-space:pre-wrap; overflow-wrap:anywhere; }
.proposal .who { display:block; font-size:12px; margin-bottom:4px; white-space:normal; color:var(--warn); }
.proposal.approved .who { color:var(--accent); }
.proposal.rejected { opacity:.6; }
.proposal.rejected .who { color:var(--bad); }
form { display:flex; gap:8px; border-top:1px solid var(--border); padding-top:12px; position:sticky; bottom:0; background:var(--bg); padding-bottom:12px; }
textarea, input { flex:1; font:inherit; color:inherit; background:var(--card); border:1px solid var(--border); border-radius:8px; padding:8px 10px; }
textarea { resize:vertical; min-height:44px; max-height:200px; }
button { font:inherit; border-radius:8px; border:1px solid var(--accent); background:var(--accent); color:#fff; padding:8px 14px; cursor:pointer; }
button.secondary { background:transparent; color:var(--muted); border-color:var(--border); }
button:disabled { opacity:.5; cursor:default; }
#status { min-height:20px; font-size:13px; color:var(--muted); }
#status.error { color:var(--bad); }
.join { margin:15vh auto 0; max-width:420px; display:flex; flex-direction:column; gap:12px; }
.join form { border:0; position:static; }
[hidden] { display:none !important; }
`;

const SCRIPT = `
(() => {
  "use strict";
  const STORE_KEY = "ryco.guest.session";
  const $ = (id) => document.getElementById(id);
  const state = { session: null, view: null, controller: null, retry: 0, ended: false };

  const ACTIVITY_LABEL = {
    "tool": "The agent used a tool",
    "approval-requested": "The agent is waiting for the owner's approval",
    "approval-resolved": "The owner answered an approval",
    "question": "The agent asked the owner a question",
    "question-resolved": "The owner answered the agent's question",
    "error": "The agent hit an error",
  };
  const ENDED_LABEL = {
    revoked: "The owner stopped sharing this thread.",
    expired: "This guest link has expired.",
    removed: "You left, or the owner removed you from this thread.",
    "thread-unavailable": "This thread is no longer available.",
  };
  const REFUSAL_LABEL = {
    unauthorized: "This guest link is not valid.",
    expired: "This guest link has expired.",
    revoked: "The owner stopped sharing this thread.",
    removed: "You left, or the owner removed you from this thread.",
    thread_unavailable: "This thread is no longer available.",
    rate_limited: "You are sending too fast. Try again in a moment.",
    too_many: "Too many messages are waiting for the owner, or the link has too many guests.",
    invalid_request: "That request was not accepted.",
  };

  const setStatus = (text, isError) => {
    const node = $("status");
    node.textContent = text || "";
    node.className = isError ? "error" : "";
  };

  const loadSession = () => {
    try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || "null"); } catch { return null; }
  };
  const saveSession = (session) => {
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify(session)); } catch {}
  };
  const clearSession = () => { try { sessionStorage.removeItem(STORE_KEY); } catch {} };

  const linkToken = () => {
    const fromHash = location.hash.startsWith("#") ? location.hash.slice(1) : "";
    if (fromHash) {
      // Keep the secret out of the address bar, screenshots and history.
      history.replaceState(null, "", location.pathname);
      return fromHash;
    }
    const stored = loadSession();
    return stored ? stored.linkToken : "";
  };

  const post = (path, body, guestToken) =>
    fetch(path, {
      method: "POST",
      headers: Object.assign({ "content-type": "application/json" }, guestToken ? { authorization: "Bearer " + guestToken } : {}),
      body: JSON.stringify(body),
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });

  const refusalText = async (response) => {
    try {
      const body = await response.json();
      return REFUSAL_LABEL[body.error] || "Request failed.";
    } catch { return "Request failed."; }
  };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const render = () => {
    const view = state.view;
    if (!view) return;
    $("title").textContent = view.title || "Shared thread";
    document.title = (view.title || "Shared thread") + " · Guest";
    const badge = $("badge");
    badge.textContent = view.status === "working" ? "Agent is working…" : "Idle";
    badge.className = "badge" + (view.status === "working" ? " working" : "");
    $("meta").textContent = "Watching as " + view.guestName + " · link expires " + new Date(view.expiresAt).toLocaleString();
    const timeline = $("timeline");
    const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 40;
    const entries = [];
    for (const message of view.messages) entries.push({ at: message.createdAt, kind: "message", message });
    for (const activity of view.activities) entries.push({ at: activity.createdAt, kind: "activity", activity });
    entries.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const children = [];
    let lastActivity = null;
    for (const entry of entries) {
      if (entry.kind === "message") {
        lastActivity = null;
        const message = entry.message;
        const node = el("div", "msg " + message.role);
        node.append(el("span", "who", message.role === "user" ? "Owner" : "Agent"));
        node.append(document.createTextNode(message.text || (message.streaming ? "…" : "")));
        if (message.attachmentCount > 0) {
          node.append(el("span", "who", message.attachmentCount + " attached file" + (message.attachmentCount === 1 ? "" : "s") + " (not shown to guests)"));
        }
        children.push(node);
      } else {
        const label = ACTIVITY_LABEL[entry.activity.category];
        if (!label) continue;
        if (lastActivity && lastActivity.category === entry.activity.category) {
          lastActivity.count += 1;
          lastActivity.node.textContent = label + " (" + lastActivity.count + "×)";
          continue;
        }
        const node = el("div", "note", label);
        lastActivity = { category: entry.activity.category, count: 1, node };
        children.push(node);
      }
    }
    for (const proposal of view.proposals) {
      if (proposal.status === "approved" && view.messages.some((m) => m.text.includes(proposal.text))) continue;
      const node = el("div", "proposal " + proposal.status);
      node.append(el("span", "who", proposal.status === "pending" ? "Your message · waiting for the owner" : proposal.status === "approved" ? "Your message · sent by the owner" : "Your message · declined by the owner"));
      node.append(document.createTextNode(proposal.text));
      children.push(node);
    }
    if (children.length === 0) children.push(el("div", "note", "No messages yet."));
    timeline.replaceChildren(...children);
    if (atBottom) window.scrollTo(0, document.body.scrollHeight);
  };

  const upsertMessage = (message) => {
    const messages = state.view.messages;
    const index = messages.findIndex((m) => m.id === message.id);
    if (index === -1) { messages.push(message); return; }
    const existing = messages[index];
    messages[index] = Object.assign({}, message, { text: !message.streaming && message.text === "" ? existing.text : message.text });
  };

  const apply = (item) => {
    switch (item.kind) {
      case "snapshot": state.view = item.view; break;
      case "message": upsertMessage(item.message); break;
      case "message-delta": {
        const existing = state.view.messages.find((m) => m.id === item.id);
        if (existing) { existing.text += item.delta; existing.streaming = true; }
        else state.view.messages.push({ id: item.id, role: item.role, text: item.delta, streaming: true, createdAt: item.createdAt, attachmentCount: 0 });
        break;
      }
      case "activity":
        if (!state.view.activities.some((a) => a.id === item.activity.id)) state.view.activities.push(item.activity);
        break;
      case "status": state.view.status = item.status; break;
      case "title": state.view.title = item.title; break;
      case "proposals": state.view.proposals = item.proposals; break;
      case "ended": end(ENDED_LABEL[item.reason] || "Sharing ended."); return;
      default: return;
    }
    render();
  };

  const end = (text) => {
    state.ended = true;
    if (state.controller) state.controller.abort();
    clearSession();
    $("composer").hidden = true;
    $("leave").hidden = true;
    setStatus(text, true);
  };

  const connect = async () => {
    if (state.ended) return;
    const controller = new AbortController();
    state.controller = controller;
    try {
      const response = await fetch("/api/guest/stream", {
        headers: { authorization: "Bearer " + state.session.guestToken },
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 410) { end(await refusalText(response)); return; }
        throw new Error("stream " + response.status);
      }
      setStatus("");
      state.retry = 0;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffer.indexOf("\\n")) !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line.trim()) apply(JSON.parse(line));
          if (state.ended) return;
        }
      }
    } catch (error) {
      if (controller.signal.aborted && state.ended) return;
    }
    if (state.ended) return;
    state.retry = Math.min(state.retry + 1, 6);
    setStatus("Reconnecting…");
    setTimeout(connect, 500 * 2 ** state.retry);
  };

  const start = (session) => {
    state.session = session;
    $("join").hidden = true;
    $("thread").hidden = false;
    connect();
  };

  const token = linkToken();
  if (!token) {
    $("join").hidden = false;
    $("join-form").hidden = true;
    $("join-status").textContent = "This page needs a guest link from the thread's owner.";
    return;
  }
  const stored = loadSession();
  if (stored && stored.linkToken === token && stored.guestToken) { start(stored); }
  else { $("join").hidden = false; $("name").focus(); }

  $("join-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = $("name").value.trim();
    if (!name) return;
    $("join-button").disabled = true;
    try {
      const response = await post("/api/guest/join", { token, name });
      if (!response.ok) { $("join-status").textContent = await refusalText(response); return; }
      const joined = await response.json();
      const session = { linkToken: token, guestToken: joined.guestToken, name: joined.name };
      saveSession(session);
      start(session);
    } catch {
      $("join-status").textContent = "Could not reach the owner's machine.";
    } finally {
      $("join-button").disabled = false;
    }
  });

  $("composer").addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = $("message").value.trim();
    if (!text || !state.session) return;
    $("send").disabled = true;
    try {
      const response = await post("/api/guest/messages", { text }, state.session.guestToken);
      if (!response.ok) { setStatus(await refusalText(response), true); return; }
      const sent = await response.json();
      $("message").value = "";
      setStatus("Sent to the owner for approval.");
      if (state.view && !state.view.proposals.some((p) => p.proposalId === sent.proposal.proposalId)) {
        state.view.proposals.push(sent.proposal);
        render();
      }
    } catch {
      setStatus("Could not send your message.", true);
    } finally {
      $("send").disabled = false;
    }
  });

  $("message").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) $("composer").requestSubmit();
  });

  $("leave").addEventListener("click", async () => {
    if (!state.session) return;
    try { await post("/api/guest/leave", {}, state.session.guestToken); } catch {}
    end("You left this thread.");
  });
})();
`;

const BODY = `<main>
<section id="join" class="join" hidden>
  <h1>Join a shared thread</h1>
  <p class="meta">You can watch this thread live and suggest messages. Nothing you send reaches the agent until the owner approves it. Files, diffs, terminal output and tool details are not shared with guests.</p>
  <form id="join-form" autocomplete="off">
    <input id="name" maxlength="40" placeholder="Your name" required>
    <button id="join-button" type="submit">Join</button>
  </form>
  <div id="join-status" class="meta"></div>
</section>
<section id="thread" hidden>
  <header>
    <h1 id="title">Shared thread</h1>
    <span id="badge" class="badge">Idle</span>
    <button id="leave" class="secondary" type="button">Leave</button>
    <div id="meta" class="meta"></div>
  </header>
  <div id="timeline" aria-live="polite"></div>
  <div id="status"></div>
  <form id="composer">
    <textarea id="message" maxlength="4000" placeholder="Suggest a message — the owner decides whether to send it"></textarea>
    <button id="send" type="submit">Send</button>
  </form>
</section>
</main>`;

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("base64");

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>Shared thread · Guest</title>
<style>${STYLE}</style>
</head>
<body>
${BODY}
<script>${SCRIPT}</script>
</body>
</html>`;

/**
 * No source but the page's own pinned script and style; requests only to this
 * node; never framed; nothing cached.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  `script-src 'sha256-${sha256(SCRIPT)}'`,
  `style-src 'sha256-${sha256(STYLE)}'`,
  "connect-src 'self'",
  "img-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export const GUEST_PAGE_HEADERS = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
} as const;

export const renderGuestPage = (): string => PAGE;
