import { createHtmlRenderMessageGate } from "@ryco/client-runtime/state/session";
import {
  htmlRenderFrameHeight,
  type HtmlRenderMessageRequest,
  type HtmlRenderMetadata,
} from "@ryco/shared/htmlRender";

import type { WirePageAsk } from "./contract.ts";
import { htmlRenderPostScript } from "./model/htmlRenderDocument.ts";
import {
  createHtmlRenderMessageDelivery,
  type HtmlRenderMessageConfirmRequest,
  type HtmlRenderMessageCopy,
} from "./model/htmlRenderMessage.ts";
import { threadTexts } from "./texts.ts";

/** Wider than any frame on a phone or a tablet. */
const WIDEST_FRAME = 100_000;
/** Views that show a page and may still speak. One that is forgotten only starts over. */
const MAX_PAGES = 24;

/** The page a view shows, and where what it asks to send would go. */
export interface ShownPage {
  /** The view's own name, new for every view. */
  readonly pageId: string;
  readonly title: string;
  /** Whether this page may send at all (`canHtmlRenderSendFromMessage`), asked again for every message. */
  readonly maySend: () => boolean;
  /** Puts the text in the chat's queue; false when the chat takes no message. */
  readonly queue: (text: string) => boolean;
}

/** What the app does about something a page said. */
export interface PageAnswer {
  /** Runs in the page's view: how its message went. */
  readonly reply: string | null;
  /** What the reader has to be asked before anything is sent. */
  readonly ask: WirePageAsk | null;
  /** Why a text the reader said yes to did not go: the page may not say so. */
  readonly problem?: string;
}

function confirmationCopy(): HtmlRenderMessageCopy {
  const t = threadTexts.read();
  return {
    title: t("page.sendTitle"),
    message: (page) => t("page.sendDetail", { page }),
    caption: (text) =>
      [
        t("page.sendLines", { count: text.split("\n").length }),
        t("page.sendCharacters", { count: Array.from(text).length }),
      ].join(", "),
    cancelText: t("page.sendCancel"),
    confirmText: t("page.sendConfirm"),
  };
}

interface Session {
  page: ShownPage;
  /** The reader's tap, which came with the message being looked at. */
  tapped: boolean;
  refused: boolean;
  asked: { readonly id: string; readonly request: HtmlRenderMessageConfirmRequest } | null;
  /** Takes the next thing the gate or the confirmation says. */
  tell: (answer: PageAnswer) => void;
  readonly gate: ReturnType<typeof createHtmlRenderMessageGate>;
}

const wireAsk = ({ id, request }: NonNullable<Session["asked"]>): WirePageAsk => ({
  id,
  title: request.title,
  detail: request.message,
  text: request.quote.text,
  caption: request.quote.caption,
  cancelLabel: request.cancelText,
  sendLabel: request.confirmText,
  delayMs: request.confirmDelayMs,
});

/**
 * Every page on screen that asked to write to its chat. The shared gate decides whether a request
 * is looked at, the reader confirms the exact text, and only `answer` with that confirmation sends
 * it: nothing a page says does.
 */
export function createPageMessages(newId: () => string) {
  const sessions = new Map<string, Session>();

  function start(page: ShownPage): Session {
    const session: Session = {
      page,
      tapped: false,
      refused: false,
      asked: null,
      tell: () => undefined,
      gate: createHtmlRenderMessageGate({
        available: () => session.page.maySend(),
        takeGesture: () => session.tapped,
        deliver: (text) =>
          createHtmlRenderMessageDelivery({
            pageTitle: session.page.title,
            copy: confirmationCopy,
            confirm: (request) => {
              session.asked = { id: newId(), request };
              session.tell({ reply: null, ask: wireAsk(session.asked) });
            },
            queue: (exact) => {
              session.refused = !session.page.queue(exact);
              // The page hears a fixed text and nothing of the chat.
              if (session.refused) throw new Error("The chat takes no message.");
            },
          })(text),
        reply: (message) => session.tell({ reply: htmlRenderPostScript(message), ask: null }),
      }),
    };
    return session;
  }

  /** What comes of `act`: the gate answers at once or right after the confirmation settled. */
  const answerTo = (session: Session, act: () => void) =>
    new Promise<PageAnswer>((resolve) => {
      session.tell = resolve;
      act();
    });

  return {
    /** A page asks to send a message. */
    said: (
      page: ShownPage,
      request: HtmlRenderMessageRequest,
      tapped: boolean,
    ): Promise<PageAnswer> => {
      const session = sessions.get(page.pageId) ?? start(page);
      sessions.delete(page.pageId);
      sessions.set(page.pageId, session);
      if (sessions.size > MAX_PAGES) sessions.delete(sessions.keys().next().value!);
      session.page = page;
      session.tapped = tapped;
      return answerTo(session, () => session.gate(request));
    },
    /**
     * The reader's answer to a question. Null when it is no longer asked. Too early a yes asks
     * again, as the shared delivery has it.
     */
    answer: (pageId: string, askId: string, send: boolean): Promise<PageAnswer> | null => {
      const session = sessions.get(pageId);
      if (session?.asked?.id !== askId) return null;
      const { request } = session.asked;
      session.asked = null;
      session.refused = false;
      return answerTo(session, send ? request.onConfirm : request.onCancel).then((answer) =>
        session.refused ? { ...answer, problem: threadTexts.read()("page.sendRefused") } : answer,
      );
    },
  };
}

/**
 * How tall a page's frame is by how wide it is, as steps: the first whose `maxWidth` is not below
 * the frame's. The row has its height before the page is read, and nothing below it moves.
 */
export function pageFrames(
  render: HtmlRenderMetadata,
): ReadonlyArray<{ readonly maxWidth: number; readonly height: number }> {
  const widths = (render.heights ?? []).flatMap(([width]) => [width - 1, width]);
  return [...widths.filter((width) => width > 0), WIDEST_FRAME].map((maxWidth) => ({
    maxWidth,
    height: htmlRenderFrameHeight(render, maxWidth),
  }));
}
