// FILE: DictationRow.tsx
// Purpose: What the composer shows while it listens: the voice as a wave that runs to the left,
//          the time, and the two ways out.
// Layer: Composer
// Exports: DictationRow

import { formatDictationElapsed } from "@ryco/client-runtime/dictation";
import { CheckIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { visibleSecondTicker } from "../../lib/perf/ticker";
import type { WebComposerDictation } from "../../speech/useComposerDictation";
import { deckMotionOff } from "./deckMotion";

const HEIGHT = 34;
const BAR = 2.6;
const STEP = 5;
const SAMPLE_MS = 55;

function Wave({ levels }: { readonly levels: WebComposerDictation["levels"] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const color = getComputedStyle(element).color;
    const still = deckMotionOff();
    const heard: number[] = [];
    let sampledAt = 0;
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (now - sampledAt > SAMPLE_MS) {
        sampledAt = now;
        heard.push(Math.min(1, 0.06 + (levels.current.at(-1) ?? 0)));
        if (heard.length > 400) heard.shift();
      }
      const width = element.clientWidth;
      const ratio = window.devicePixelRatio || 1;
      if (element.width !== Math.round(width * ratio)) {
        element.width = Math.round(width * ratio);
        element.height = HEIGHT * ratio;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, HEIGHT);
      context.fillStyle = color;
      const run = still ? 0 : ((now - sampledAt) / SAMPLE_MS) * STEP;
      for (let index = 0; index < heard.length; index += 1) {
        const x = width - 4 - index * STEP - run + STEP;
        if (x < 0) break;
        const height = Math.max(3, heard[heard.length - 1 - index]! * (HEIGHT - 6));
        // It fades out where it leaves.
        context.globalAlpha = Math.min(1, x / 70) * 0.8;
        context.beginPath();
        context.roundRect(x, (HEIGHT - height) / 2, BAR, height, BAR / 2);
        context.fill();
      }
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [levels]);
  return <canvas ref={canvas} aria-hidden height={HEIGHT} />;
}

function Time({ startedAt }: { readonly startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => visibleSecondTicker.subscribe(() => setNow(Date.now())), []);
  return <span className="tabular-nums">{formatDictationElapsed((now - startedAt) / 1000)}</span>;
}

export function DictationRow({ dictation }: { readonly dictation: WebComposerDictation }) {
  const { snapshot, controller } = dictation;
  const { phase } = snapshot.state;
  const listening = phase === "listening" && snapshot.startedAt !== null;
  return (
    <div className="composer-dictation" data-dictation-phase={phase}>
      <button
        type="button"
        className="composer-tool"
        aria-label="Cancel dictation"
        onPointerDown={(event) => event.preventDefault()}
        onClick={controller.cancel}
      >
        <XIcon aria-hidden />
      </button>
      {listening ? (
        <>
          <Wave levels={dictation.levels} />
          <Time startedAt={snapshot.startedAt!} />
        </>
      ) : (
        <span role="status" className="flex-1">
          {phase === "finishing" ? "Transcribing…" : "Starting…"}
        </span>
      )}
      <button
        type="button"
        className="composer-tool"
        aria-label="Finish dictation"
        disabled={phase !== "listening"}
        onPointerDown={(event) => event.preventDefault()}
        onClick={controller.finish}
      >
        <CheckIcon aria-hidden />
      </button>
    </div>
  );
}
