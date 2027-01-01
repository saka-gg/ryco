// FILE: deckParts.tsx
// Purpose: The small pieces every part of the deck is made of: marks, rows, buttons, the fold,
//          and the frame around something that needs the reader.
// Layer: Composer
// Exports: Mono, Bars, Spin, Dot, Act, IconAct, DeckButton, OptionPill, Fold, Changing, Elapsed,
//          DeckRow, Note, Ask, AskPagerContext, AskTag, stopEnter

import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { visibleSecondTicker } from "../../lib/perf/ticker";
import { cn } from "../../lib/utils";
import { fitBars, type BarState } from "./deck.logic";
import { deckAnimate, deckMotionOff } from "./deckMotion";

export function Mono(props: { readonly initials: string; readonly color: string }) {
  return (
    <span aria-hidden className="deck-mono" style={{ "--c": props.color } as CSSProperties}>
      {props.initials}
    </span>
  );
}

export function Bars(props: { readonly states: ReadonlyArray<BarState>; readonly big?: boolean }) {
  return (
    <span aria-hidden className="deck-bars" data-big={props.big || undefined}>
      {fitBars(props.states).map((state, index) => (
        <i key={index} data-s={state} />
      ))}
    </span>
  );
}

export const Spin = () => <span aria-hidden className="deck-spin" />;

export const Dot = (props: { readonly tone: "am" | "run" }) => (
  <span aria-hidden className="deck-dot" data-tone={props.tone} />
);

export const Done = () => <CheckIcon aria-hidden className="deck-appear t-ok" />;

/** A small text button at the end of a row or a line. */
export function Act({ className, ...rest }: ComponentProps<"button">) {
  return <button type="button" {...rest} className={cn("deck-act", className)} />;
}

export function IconAct(
  props: Omit<ComponentProps<"button">, "aria-label"> & { readonly label: string },
) {
  const { label, title, ...rest } = props;
  return <Act {...rest} aria-label={label} title={title ?? label} />;
}

export function DeckButton(
  props: ComponentProps<"button"> & { readonly look?: "primary" | "quiet" },
) {
  const { look, className, ...rest } = props;
  return (
    <button type="button" {...rest} className={cn("deck-button", className)} data-look={look} />
  );
}

export function OptionPill(
  props: ComponentProps<"button"> & {
    readonly chosen?: boolean;
    readonly quiet?: boolean;
    readonly shortcut?: number | undefined;
  },
) {
  const { chosen = false, quiet = false, shortcut, children, ...rest } = props;
  return (
    <button
      type="button"
      aria-keyshortcuts={shortcut === undefined ? undefined : String(shortcut)}
      title={shortcut === undefined ? undefined : `Press ${shortcut}`}
      {...rest}
      className="deck-option"
      data-chosen={chosen || undefined}
      data-quiet={quiet || undefined}
    >
      {chosen ? <CheckIcon aria-hidden /> : null}
      <span className="min-w-0">{children}</span>
    </button>
  );
}

/**
 * Opens and closes what belongs to a row. What it holds is mounted while it can be seen, so
 * nothing is read or subscribed to for a row nobody opened.
 */
export function Fold(props: { readonly open: boolean; readonly children: ReactNode }) {
  const { open } = props;
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  return (
    <div
      className="deck-fold"
      data-open={open}
      inert={!open}
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget) setMounted(false);
      }}
    >
      <div>{mounted ? props.children : null}</div>
    </div>
  );
}

/** Text that fades to what it says next. */
export function Changing(props: {
  readonly text: string;
  readonly className?: string;
  readonly shimmer?: boolean;
}) {
  const { text } = props;
  const element = useRef<HTMLSpanElement>(null);
  const shown = useRef(text);
  useLayoutEffect(() => {
    if (shown.current === text) return;
    shown.current = text;
    if (deckMotionOff()) return;
    element.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
  }, [text]);
  return (
    <span
      ref={element}
      className={cn("trunc", props.className, props.shimmer && "deck-shimmer")}
      title={text}
    >
      {text}
    </span>
  );
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m ${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A running time. It ticks in the DOM on the shared clock, without a render a second. */
export function Elapsed(props: { readonly since: number; readonly before?: number }) {
  const { since, before = 0 } = props;
  const element = useRef<HTMLSpanElement>(null);
  const [first] = useState(() => formatElapsed(Date.now() - since + before));
  useEffect(
    () =>
      visibleSecondTicker.subscribe((now) => {
        if (element.current) element.current.textContent = formatElapsed(now - since + before);
      }),
    [since, before],
  );
  return <span ref={element}>{first}</span>;
}

interface DeckRowProps {
  readonly lead: ReactNode;
  readonly name: string;
  readonly sub?: string | ReactNode;
  readonly shimmer?: boolean;
  readonly time?: ReactNode;
  readonly actions?: ReactNode;
  /** The actions stay in view: something in them is going on. */
  readonly pinned?: boolean;
  readonly details?: ReactNode;
  readonly openAtFirst?: boolean;
  readonly grip?: ReactNode;
  /** Said for the row as a whole where its parts would not tell it apart. */
  readonly label?: string;
}

/** One thing that runs: what it is, what it does now, and what the reader can do about it. */
export function DeckRow(props: DeckRowProps) {
  const [open, setOpen] = useState(props.openAtFirst === true);
  const { sub, details } = props;
  const parts = (
    <>
      <span className="deck-ic">{props.lead}</span>
      <span className="nm trunc" title={props.name}>
        {props.name}
      </span>
      {typeof sub === "string" ? (
        sub === "" ? null : (
          <Changing text={sub} className="sb" shimmer={props.shimmer === true} />
        )
      ) : sub ? (
        <span className="sb trunc">{sub}</span>
      ) : null}
    </>
  );
  return (
    <>
      <div className="deck-row">
        {props.grip}
        {details ? (
          <button
            type="button"
            className="deck-hit"
            aria-expanded={open}
            aria-label={props.label}
            onClick={() => setOpen((value) => !value)}
          >
            {parts}
          </button>
        ) : (
          <div className="deck-hit">{parts}</div>
        )}
        {props.time ? <span className="deck-time">{props.time}</span> : null}
        {props.actions ? (
          <span className="deck-acts" data-pinned={props.pinned || undefined}>
            {props.actions}
          </span>
        ) : null}
      </div>
      {details ? (
        <Fold open={open}>
          <div className="deck-details">{details}</div>
        </Fold>
      ) : null}
    </>
  );
}

export function Note(props: {
  readonly icon?: ReactNode;
  readonly children: ReactNode;
  readonly actions?: ReactNode;
  readonly role?: "status";
}) {
  return (
    <div className="deck-note">
      {props.icon ? <span className="deck-ic">{props.icon}</span> : null}
      <span className="trunc" role={props.role}>
        {props.children}
      </span>
      {props.actions ? <span className="r">{props.actions}</span> : null}
    </div>
  );
}

/* ---- something that needs the reader ---- */

interface AskPager {
  /** Zero-based place of the one in view. */
  readonly position: number;
  readonly count: number;
  readonly onTurn: (step: 1 | -1) => void;
}

/** Null where one stands alone, as in a chat's own row. */
export const AskPagerContext = createContext<AskPager | null>(null);

function Pager() {
  const pager = use(AskPagerContext);
  const count = useRef<HTMLSpanElement>(null);
  const text = pager === null ? "" : `${pager.position + 1} of ${pager.count}`;
  const shown = useRef(text);
  const several = pager !== null && pager.count > 1;
  useLayoutEffect(() => {
    if (shown.current === text) return;
    shown.current = text;
    if (!several || deckMotionOff()) return;
    count.current?.animate([{ color: "var(--foreground)" }, { color: "var(--muted-foreground)" }], {
      duration: 900,
    });
  }, [several, text]);
  if (!several) return null;
  return (
    <span className="deck-pager" role="group" aria-label="What needs you" data-deck-pager>
      <IconAct label="Previous" onClick={() => pager.onTurn(-1)}>
        <ChevronLeftIcon aria-hidden />
      </IconAct>
      <span ref={count} className="n" aria-live="polite">
        {text}
      </span>
      <IconAct label="Next" onClick={() => pager.onTurn(1)}>
        <ChevronRightIcon aria-hidden />
      </IconAct>
    </span>
  );
}

/** Who asks, whether it waits, what it is about, and the ways to answer. */
export function Ask(props: {
  readonly kind: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly who: string;
  readonly state: "can wait" | "is waiting" | "needs you";
  readonly title?: ReactNode;
  readonly children?: ReactNode;
  readonly tight?: boolean;
}) {
  return (
    <section
      className="deck-ask"
      data-tight={props.tight || undefined}
      aria-label={props.label}
      data-ask={props.kind}
    >
      <div className="deck-source">
        {props.icon}
        <b className="trunc">{props.who}</b>
        <span className="say">{props.state}</span>
        <Pager />
      </div>
      {props.title ? <div className="deck-title">{props.title}</div> : null}
      {props.children}
    </section>
  );
}

/** A quiet word beside the answers, or what went wrong with one. */
export function AskTag(props: {
  readonly children: ReactNode;
  readonly tone?: "am" | "bad";
  readonly role?: "status" | "alert";
}) {
  return (
    <span className="deck-tag" data-tone={props.tone} role={props.role}>
      {props.children}
    </span>
  );
}

/** The deck lives inside the composer's form: Enter in a field of its own must not send. */
export function stopEnter(event: KeyboardEvent, then: () => void): void {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  then();
}

/** Drop-in for something that glides back after the pointer let go of it. */
export function dropBack(element: HTMLElement, from: string): void {
  if (deckMotionOff()) return;
  deckAnimate(element, [{ transform: from }, { transform: "none" }], { duration: 240 });
}
