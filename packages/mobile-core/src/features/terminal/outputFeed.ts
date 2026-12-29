import type { WireTerminalOutput } from "./contract.ts";
import type {
  NativeTerminalMessage,
  RendererTerminalMessage,
} from "./model/terminalBridgeProtocol.ts";
import { endsInSecretPrompt, PROMPT_TAIL_UNITS } from "./model/terminalSecretPrompt.ts";

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu;

interface Row {
  readonly wire: WireTerminalOutput;
  /** What the controller hears once the emulator has read it. */
  readonly receipt: RendererTerminalMessage | null;
}

/**
 * The controller's renderer, as rows of a topic: the controller's messages wait here in order until
 * the emulators have read them. Reading them is what lets it send more.
 */
export function createOutputFeed(ports: {
  readonly receive: (message: RendererTerminalMessage) => void;
  readonly onChange: () => void;
}) {
  let number = 0;
  let rows: ReadonlyArray<Row> = [];
  let wire: ReadonlyArray<WireTerminalOutput> = [];
  let size: { readonly cols: number; readonly rows: number } | null = null;
  let activeTerminalId: string | null = null;
  /** The first half of a character whose second half comes with the next output. */
  const carried = new Map<string, string>();
  const tails = new Map<string, string>();

  const change = (next: ReadonlyArray<Row>) => {
    rows = next;
    wire = rows.map((row) => row.wire);
    ports.onChange();
  };
  /** Whole characters only: half a one cannot cross the bridge. */
  const whole = (terminalId: string, data: string) => {
    const text = (carried.get(terminalId) ?? "") + data;
    const last = text.charCodeAt(text.length - 1);
    const half = last >= 0xd800 && last <= 0xdbff;
    if (half) carried.set(terminalId, text.slice(-1));
    else carried.delete(terminalId);
    return (half ? text.slice(0, -1) : text).replace(LONE_SURROGATE, "\uFFFD");
  };
  const add = (
    terminalId: string,
    kind: WireTerminalOutput["kind"],
    data = "",
    receipt: RendererTerminalMessage | null = null,
  ) => {
    number += 1;
    const row = { wire: { id: `${number}`, number, terminalId, kind, data }, receipt };
    // What starts a terminal over makes what waited for it pointless. A clear does not: the
    // controller still waits to hear of the rows before it.
    const kept =
      kind === "replace" || kind === "forget"
        ? rows.filter((waiting) => waiting.wire.terminalId !== terminalId)
        : rows;
    change([...kept, row]);
  };
  const reportSize = (terminalId: string) => {
    if (size !== null) ports.receive({ type: "resize", terminalId, ...size });
  };

  return {
    read: () => wire,
    /** The output ends in a prompt for a password or a code. */
    asksForSecret: (terminalId: string | null) =>
      terminalId !== null && endsInSecretPrompt(tails.get(terminalId) ?? ""),
    /** The controller's messages. Always taken: a phone's memory holds a megabyte. */
    send: (message: NativeTerminalMessage): boolean => {
      switch (message.type) {
        case "hydrate": {
          const { terminalId, hydration, history } = message;
          carried.delete(terminalId);
          tails.set(terminalId, history.slice(-PROMPT_TAIL_UNITS));
          add(terminalId, "replace", whole(terminalId, history), {
            type: "hydrated",
            terminalId,
            hydration,
          });
          return true;
        }
        case "write": {
          const { terminalId, sequence } = message;
          tails.set(
            terminalId,
            ((tails.get(terminalId) ?? "") + message.data).slice(-PROMPT_TAIL_UNITS),
          );
          add(terminalId, "write", whole(terminalId, message.data), {
            type: "written",
            terminalId,
            sequence,
          });
          return true;
        }
        case "clear":
          tails.delete(message.terminalId);
          add(message.terminalId, "clear");
          return true;
        case "dispose":
          carried.delete(message.terminalId);
          tails.delete(message.terminalId);
          add(message.terminalId, "forget");
          return true;
        case "activate":
          activeTerminalId = message.terminalId;
          reportSize(message.terminalId);
          return true;
        // The screen has these from the topic's state.
        case "appearance":
        case "connection":
        case "focus":
        case "blur":
        case "requestSelection":
          return true;
      }
    },
    resize: (cols: number, lines: number) => {
      size = { cols, rows: lines };
      if (activeTerminalId !== null) reportSize(activeTerminalId);
    },
    /** Every row up to `through` was read. */
    progress: (through: number) => {
      const done = rows.filter((row) => row.wire.number <= through);
      if (done.length === 0) return;
      change(rows.filter((row) => row.wire.number > through));
      for (const { receipt } of done) if (receipt !== null) ports.receive(receipt);
    },
  };
}

export type OutputFeed = ReturnType<typeof createOutputFeed>;
