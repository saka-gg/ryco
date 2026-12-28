// What moves on the Hub's pages, and what must not: a refresh, a second visit, reduced motion.
import "../../../index.css";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { render } from "vitest-browser-react";

import {
  applyAppearancePreferencesToDocument,
  resetAppearancePreference,
  setAppearancePreference,
} from "../../../themes/appearancePreferences";
import {
  HUB_ITEM_ATTRIBUTE,
  HubChangingText,
  HubEntrance,
  HubStatusDot,
  resetHubEntrancesForTests,
  useHubEntrance,
  useHubListMotion,
} from "./HubMotion";

function List({ ids }: { readonly ids: ReadonlyArray<string> }) {
  const ref = useHubListMotion<HTMLUListElement>(ids.join(" "));
  return (
    <ul ref={ref} className="relative w-80">
      {ids.map((id) => (
        <li key={id} {...{ [HUB_ITEM_ATTRIBUTE]: id }} className="relative h-10">
          {id}
        </li>
      ))}
    </ul>
  );
}

function Page({ ready, version }: { readonly ready: boolean; readonly version: number }) {
  const entering = useHubEntrance("apps", ready);
  return ready ? (
    <HubEntrance index={0} active={entering}>
      <p>version {version}</p>
    </HubEntrance>
  ) : null;
}

const itemOf = (id: string) =>
  document.querySelector<HTMLElement>(`[${HUB_ITEM_ATTRIBUTE}="${id}"]`)!;
const animationsOf = (id: string) =>
  itemOf(id)
    .getAnimations()
    .filter((animation) =>
      (animation.effect as KeyframeEffect).getKeyframes().some((frame) => "transform" in frame),
    );
const movesOf = (id: string) => animationsOf(id).length;

let mounted: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  resetHubEntrancesForTests();
  resetAppearancePreference("motion");
  applyAppearancePreferencesToDocument();
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  resetAppearancePreference("motion");
  applyAppearancePreferencesToDocument();
});

describe("a list whose order changes", () => {
  it("moves the items that changed place, from where they were", async () => {
    mounted = await render(<List ids={["a", "b", "c"]} />);
    expect(movesOf("a") + movesOf("b") + movesOf("c")).toBe(0);
    const before = itemOf("c").getBoundingClientRect().top;

    await mounted.rerender(<List ids={["c", "a", "b"]} />);
    for (const id of ["a", "b", "c"]) expect(movesOf(id), id).toBe(1);
    const [move] = animationsOf("c");
    move!.pause();
    move!.currentTime = 0;
    expect(itemOf("c").getBoundingClientRect().top).toBeCloseTo(before, 0);
    // It passes in front of the others, and their words do not show through it.
    expect(getComputedStyle(itemOf("c")).zIndex).toBe("1");
    expect(getComputedStyle(itemOf("a")).zIndex).toBe("0");
    expect(getComputedStyle(itemOf("c")).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  it("goes on from where an interrupted move is on screen", async () => {
    mounted = await render(<List ids={["a", "b", "c"]} />);
    await mounted.rerender(<List ids={["c", "a", "b"]} />);
    const [move] = animationsOf("c");
    move!.pause();
    move!.currentTime = 60;
    const caught = itemOf("c").getBoundingClientRect().top;

    await mounted.rerender(<List ids={["a", "b", "c"]} />);
    const [back] = animationsOf("c");
    back!.pause();
    back!.currentTime = 0;
    expect(itemOf("c").getBoundingClientRect().top).toBeCloseTo(caught, 0);
  });

  it("is still when the same list is read again, and brings in only what is new", async () => {
    mounted = await render(<List ids={["a", "b"]} />);
    await mounted.rerender(<List ids={["a", "b"]} />);
    expect(movesOf("a") + movesOf("b")).toBe(0);
    await mounted.rerender(<List ids={["a", "b", "c"]} />);
    expect([movesOf("a"), movesOf("b"), movesOf("c")]).toEqual([0, 0, 1]);
  });

  it("moves nothing under the app's own reduced motion", async () => {
    setAppearancePreference("motion", "reduce");
    applyAppearancePreferencesToDocument();
    mounted = await render(<List ids={["a", "b", "c"]} />);
    await mounted.rerender(<List ids={["d", "c", "a", "b"]} />);
    for (const id of ["a", "b", "c", "d"]) expect(movesOf(id), id).toBe(0);
  });
});

describe("a page's entrance", () => {
  it("starts with the content and is not played again, for a refresh or another visit", async () => {
    mounted = await render(<Page ready={false} version={1} />);
    await mounted.rerender(<Page ready version={1} />);
    expect(document.querySelectorAll(".hub-enter")).toHaveLength(1);
    await expect.poll(() => document.querySelectorAll(".hub-enter").length).toBe(0);

    await mounted.rerender(<Page ready version={2} />);
    expect(document.querySelectorAll(".hub-enter")).toHaveLength(0);
    await mounted.unmount();
    mounted = await render(<Page ready version={3} />);
    expect(document.querySelectorAll(".hub-enter")).toHaveLength(0);
  });
});

describe("a state that changes", () => {
  function State({ on }: { readonly on: boolean }) {
    return (
      <p>
        <HubStatusDot live={on} className="size-2" />
        <HubChangingText text={on ? "Apps on" : "Apps off"} />
      </p>
    );
  }
  const running = () => document.querySelector("p")!.getAnimations({ subtree: true }).length;

  it("is seen once when it turns live, and not at all while it stays the same", async () => {
    mounted = await render(<State on={false} />);
    await mounted.rerender(<State on={false} />);
    expect(running()).toBe(0);
    // The words and the ring.
    await mounted.rerender(<State on />);
    expect(running()).toBe(2);
    await expect.poll(running).toBe(0);
    // Going away is only said, never announced with a ring.
    await mounted.rerender(<State on={false} />);
    expect(running()).toBe(1);
  });

  it("only says it under reduced motion", async () => {
    setAppearancePreference("motion", "reduce");
    applyAppearancePreferencesToDocument();
    mounted = await render(<State on={false} />);
    await mounted.rerender(<State on />);
    expect(running()).toBe(0);
    expect(document.querySelector("p")!.textContent).toBe("Apps on");
  });
});
