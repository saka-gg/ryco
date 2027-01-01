// FILE: sendFlight.ts
// Purpose: What the reader typed moves from the prompt to its place in the timeline when sent.
// Layer: Chat
// Exports: armSendFlight, takeSendFlight

import { deckMotionOff } from "../composerDeck/deckMotion";

const FLIGHT_MS = 460;
/** A message that shows up later than this did not just leave the prompt (it was queued). */
const ARMED_MS = 800;
/** The bubble's background fades in after this share of the way. */
const BARE_UNTIL = 0.25;
/** What a clone loses once it stands outside the timeline. */
const INHERITED = ["color", "font-family", "font-size", "font-weight", "line-height"];

let armed: { readonly left: number; readonly top: number; readonly at: number } | null = null;

/** The prompt was just sent: the next message to arrive starts where its text stands. */
export function armSendFlight(prompt: Element | null): void {
  armed = null;
  if (prompt === null || !prompt.textContent?.trim() || deckMotionOff()) return;
  const { left, top } = prompt.getBoundingClientRect();
  armed = { left, top, at: performance.now() };
}

/** What cubic-bezier(.22,1,.36,1), the easing of everything on the composer, stands for. */
const ease = (progress: number) => 1 - (1 - progress) ** 5;

/** Takes the armed flight for this bubble, if there is one. Returns how to break it off. */
export function takeSendFlight(bubble: HTMLElement): (() => void) | undefined {
  const flight = armed;
  armed = null;
  if (flight === null || performance.now() - flight.at > ARMED_MS) return undefined;
  const look = getComputedStyle(bubble);
  const ghost = bubble.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("data-user-message-bubble");
  ghost.setAttribute("aria-hidden", "true");
  ghost.dataset.sendFlight = "";
  ghost.inert = true;
  for (const property of INHERITED) {
    ghost.style.setProperty(property, look.getPropertyValue(property));
  }
  Object.assign(ghost.style, {
    position: "fixed",
    left: "0",
    top: "0",
    margin: "0",
    // Rounded up, so its lines break where the bubble's do.
    width: `${Math.ceil(bubble.getBoundingClientRect().width) + 1}px`,
    zIndex: "40",
    pointerEvents: "none",
    backgroundColor: "transparent",
  });
  const background = look.backgroundColor;
  const startX = flight.left - parseFloat(look.paddingLeft);
  const startY = flight.top - parseFloat(look.paddingTop);
  const start = performance.now();
  let frame = 0;
  const end = () => {
    cancelAnimationFrame(frame);
    ghost.remove();
    bubble.style.visibility = "";
  };
  const move = () => {
    const progress = Math.min(1, (performance.now() - start) / FLIGHT_MS);
    if (progress === 1 || !bubble.isConnected) {
      end();
      return;
    }
    // The timeline scrolls to its end meanwhile, so the goal is read in every frame.
    const goal = bubble.getBoundingClientRect();
    const left = 1 - ease(progress);
    ghost.style.transform = `translate(${goal.left + (startX - goal.left) * left}px, ${goal.top + (startY - goal.top) * left}px)`;
    const shade = Math.max(0, (ease(progress) - BARE_UNTIL) / (1 - BARE_UNTIL));
    ghost.style.backgroundColor = `color-mix(in srgb, ${background} ${shade * 100}%, transparent)`;
    frame = requestAnimationFrame(move);
  };
  bubble.style.visibility = "hidden";
  document.body.append(ghost);
  move();
  return () => {
    if (!ghost.isConnected) return;
    end();
    // The row was only mounted anew; its next bubble sets off again.
    armed ??= flight;
  };
}
