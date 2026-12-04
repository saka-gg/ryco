/**
 * htmlRenderFrame - The frame document a web client shows an agent's HTML
 * render in.
 *
 * A `srcdoc` (or blob: or data:) frame inherits its embedder's
 * Content-Security-Policy, so under a host with a strict policy (the hosted
 * Hub allows only its own scripts) a page's inline scripts, CDN libraries and
 * remote images are all refused: charts come up empty or not at all. The page
 * runs instead in this frame document, served from the client's own origin
 * with a policy of its own. It is static and holds no data: once loaded it
 * tells its parent it is ready, and the parent answers with the page, which
 * replaces the frame document (`document.open`, which also drops the frame's
 * listener, so each load takes exactly one page). A page that reloads itself
 * loads the frame document again, which asks again.
 *
 * Its policy sandboxes it even when opened outside a frame, so the document
 * never runs with the client's origin, and it takes a page only from a parent
 * on its own origin, so another site that frames it cannot put a page in it.
 *
 * @module htmlRenderFrame
 */

/**
 * The frame document's file in the web build: `apps/web/public`, where it is
 * the source (the browser suite runs every page through it).
 */
export const HTML_RENDER_FRAME_FILE = "html-render-frame.html";

/** The frame document's path on a host that serves the web build at its root. */
export const HTML_RENDER_FRAME_PATH = `/${HTML_RENDER_FRAME_FILE}`;

/**
 * The response policy a host serves the frame document with. `sandbox` gives
 * it an opaque origin wherever it is opened (the embedding frame's sandbox
 * attribute only covers the client's own frames); `frame-ancestors` keeps it
 * to the client's own pages. Everything else stays open, as for a srcdoc frame
 * under a host without a policy: the page carries its own
 * (`HTML_RENDER_DOCUMENT_CSP`).
 */
export const HTML_RENDER_FRAME_CONTENT_SECURITY_POLICY =
  "sandbox allow-scripts allow-forms; frame-ancestors 'self'; object-src 'none'; form-action 'none'";

/** The frame document tells its parent it is ready for a page (MCP Apps' sandbox proxy). */
const FRAME_READY_METHOD = "ui/notifications/sandbox-proxy-ready";
/** The parent hands the frame document its page. */
const FRAME_DOCUMENT_METHOD = "ui/notifications/sandbox-resource-ready";

/** Whether a message is the frame document saying it is ready for a page. */
export function isHtmlRenderFrameReady(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { readonly jsonrpc?: unknown }).jsonrpc === "2.0" &&
    (data as { readonly method?: unknown }).method === FRAME_READY_METHOD
  );
}

/** The message that hands the frame document its page. */
export function htmlRenderFrameDocumentMessage(html: string) {
  return { jsonrpc: "2.0", method: FRAME_DOCUMENT_METHOD, params: { html } } as const;
}
