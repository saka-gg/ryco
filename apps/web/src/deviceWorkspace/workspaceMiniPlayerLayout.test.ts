import { describe, expect, it } from "vite-plus/test";

import {
  MINI_PLAYER_EDGE_GAP,
  moveMiniPlayer,
  resizeMiniPlayer,
  resolveMiniPlayerFrame,
} from "./workspaceMiniPlayerLayout";

const container = { width: 1000, height: 800 };
const aspect = 0.5;

describe("workspace mini-player layout", () => {
  it("starts in the top-right corner at its default size", () => {
    const frame = resolveMiniPlayerFrame({ width: null, position: null, aspect, container });
    expect(frame.x + frame.width).toBe(container.width - MINI_PLAYER_EDGE_GAP);
    expect(frame.y).toBe(MINI_PLAYER_EDGE_GAP);
    expect(frame.height).toBeCloseTo(frame.width / aspect, 0);
  });

  it("can shrink a wide view-only preview while fitting both rows of controls", () => {
    const input = { aspect: 16 / 9, container };
    const start = resolveMiniPlayerFrame({ ...input, width: null, position: null });
    const frame = resizeMiniPlayer({ ...input, start, direction: "west", delta: { x: 240, y: 0 } });
    expect(frame.width).toBe(160);
    expect(frame.height).toBe(90);
    expect(frame.x + frame.width).toBe(start.x + start.width);
  });

  it("keeps clear of the composer below it", () => {
    const frame = resolveMiniPlayerFrame({
      width: 300,
      position: { x: 400, y: 700 },
      aspect,
      container,
      obstacles: { composer: { left: 200, right: 800, height: 150 } },
    });
    expect(frame.y + frame.height).toBeLessThanOrEqual(800 - 150 - MINI_PLAYER_EDGE_GAP);
  });

  it("stays inside the column when the column shrinks, without forgetting its width", () => {
    const frame = resolveMiniPlayerFrame({
      width: 600,
      position: { x: 380, y: 10 },
      aspect: 2,
      container: { width: 400, height: 800 },
    });
    expect(frame.x).toBeGreaterThanOrEqual(MINI_PLAYER_EDGE_GAP);
    expect(frame.x + frame.width).toBeLessThanOrEqual(400 - MINI_PLAYER_EDGE_GAP);
  });

  it("resizes from the left edge and keeps the right edge in place", () => {
    const start = resolveMiniPlayerFrame({
      width: 200,
      position: { x: 500, y: 100 },
      aspect,
      container,
    });
    const next = resizeMiniPlayer({
      start,
      direction: "west",
      delta: { x: -50, y: 0 },
      aspect,
      container,
    });
    expect(next.width).toBe(250);
    expect(next.x + next.width).toBe(start.x + start.width);
    expect(next.height).toBeCloseTo(next.width / aspect, 0);
  });

  it("follows the aspect-ratio diagonal from a corner", () => {
    const start = resolveMiniPlayerFrame({
      width: 200,
      position: { x: 100, y: 100 },
      aspect,
      container,
    });
    const next = resizeMiniPlayer({
      start,
      direction: "south-east",
      delta: { x: 20, y: 40 },
      aspect,
      container,
    });
    expect(next.width).toBe(220);
    expect(next.x).toBe(start.x);
    expect(next.y).toBe(start.y);
  });
});

describe("placing previews beneath the right sidebar", () => {
  const sidebar = { right: 1060, bottom: 342 };
  const composer = { left: 0, right: 1000, height: 100 };
  const obstacles = { sidebar, composer };
  const input = { container, obstacles, aspect, width: null, position: null };
  it("uses the full right edge below the rail, and fits a tall device above the composer", () => {
    const start = resolveMiniPlayerFrame(input);
    const beside = moveMiniPlayer(start, { x: 300, y: 0 }, container, obstacles, aspect);
    expect(beside.x + beside.width).toBe(988);
    const under = moveMiniPlayer(start, { x: 300, y: 342 }, container, obstacles, aspect);
    expect(under).toEqual({ x: 893, y: 354, width: 167, height: 334, sidebarOffset: 0 });
    const smaller = resizeMiniPlayer({
      ...input,
      start: under,
      direction: "west",
      delta: { x: 5, y: 0 },
    });
    expect(smaller.x + smaller.width).toBe(sidebar.right);
    expect(smaller.width).toBe(162);
    expect(smaller.y).toBe(354);
    const back = moveMiniPlayer(smaller, { x: -120, y: -230 }, container, obstacles, aspect);
    expect(back.sidebarOffset).toBeUndefined();
    expect(back.x + back.width).toBe(940);
  });
  it("follows a resized sidebar, and returns to the chat when there is too little space", () => {
    const position = { x: 22, y: 50, sidebarOffset: 0 };
    const docked = resolveMiniPlayerFrame({ ...input, position });
    const wider = { right: 1260, bottom: 200 };
    const next = resolveMiniPlayerFrame({
      ...input,
      position: docked,
      container: { width: 1200, height: 800 },
      obstacles: { ...obstacles, sidebar: wider },
    });
    expect(next.y).toBe(212);
    expect(next.x + next.width).toBe(wider.right);
    expect(next.width).toBeGreaterThan(docked.width);
    for (const rail of [null, { right: 1060, bottom: 610 }]) {
      const fallback = resolveMiniPlayerFrame({
        ...input,
        position,
        obstacles: { composer, sidebar: rail },
      });
      expect(fallback).toMatchObject({ x: 22, y: 50 });
      expect(fallback.width).toBe(280);
    }
  });
  it("preserves a lower placement when dragged into the bottom right", () => {
    const start = resolveMiniPlayerFrame({ ...input, aspect: 2 });
    const under = moveMiniPlayer(start, { x: 100, y: 900 }, container, obstacles, 2);
    expect(under.x + under.width).toBe(sidebar.right);
    expect(under.y + under.height).toBe(688);
    expect(resolveMiniPlayerFrame({ ...input, aspect: 2, position: under })).toEqual(under);
  });
});
