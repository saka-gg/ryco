import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const supervisor = vi.hoisted(() => {
  const refCounts = new Map<string, number>();
  const retain = vi.fn((environmentId: string, threadId: string) => {
    const key = `${environmentId}:${threadId}`;
    refCounts.set(key, (refCounts.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      refCounts.set(key, (refCounts.get(key) ?? 0) - 1);
    };
  });
  const desktop = vi.fn((_environmentId: string, _threadId: string) => vi.fn());
  return { refCounts, retain, desktop };
});

vi.mock("../environments/runtime/service", () => ({
  retainThreadDetailSubscription: supervisor.retain,
}));

vi.mock("../platform/desktopWorkspace", () => ({
  retainDesktopWorkspaceThreadScope: supervisor.desktop,
}));

import {
  prewarmRoutedThread,
  prewarmThreadDetailSubscription,
  releaseThreadDetailPrewarm,
  releaseThreadDetailPrewarmsExcept,
  resetThreadDetailPrewarmsForTests,
  retainRoutedThreadDesktopScope,
  THREAD_DETAIL_NAVIGATION_RETAIN_MS,
} from "./threadDetailPrewarm";

const environmentId = "env-1" as EnvironmentId;
const threadA = "thread-a" as ThreadId;
const threadB = "thread-b" as ThreadId;
const refCount = (threadId: ThreadId) => supervisor.refCounts.get(`${environmentId}:${threadId}`);

beforeEach(() => {
  vi.useFakeTimers();
  supervisor.refCounts.clear();
  supervisor.retain.mockClear();
  supervisor.desktop.mockClear();
});

afterEach(() => {
  resetThreadDetailPrewarmsForTests();
  vi.useRealTimers();
});

describe("prewarmThreadDetailSubscription", () => {
  it("retains synchronously, before any chunk or effect runs", () => {
    prewarmThreadDetailSubscription(environmentId, threadA);

    expect(supervisor.retain).toHaveBeenCalledWith(environmentId, threadA);
    expect(refCount(threadA)).toBe(1);
  });

  it("holds one retain per thread and refreshes its deadline on repeated calls", () => {
    prewarmThreadDetailSubscription(environmentId, threadA);
    vi.advanceTimersByTime(THREAD_DETAIL_NAVIGATION_RETAIN_MS - 1_000);
    // The welcome prewarm followed by the route loader, or a loader re-run.
    prewarmThreadDetailSubscription(environmentId, threadA);

    expect(supervisor.retain).toHaveBeenCalledOnce();
    expect(refCount(threadA)).toBe(1);
    vi.advanceTimersByTime(THREAD_DETAIL_NAVIGATION_RETAIN_MS - 1);
    expect(refCount(threadA)).toBe(1);
    vi.advanceTimersByTime(1);
    expect(refCount(threadA)).toBe(0);
  });

  it("hands the subscription over once the view holds its own retain", () => {
    prewarmThreadDetailSubscription(environmentId, threadA);
    const releaseView = supervisor.retain(environmentId, threadA);

    releaseThreadDetailPrewarm(environmentId, threadA);
    expect(refCount(threadA)).toBe(1);
    // The deadline no longer applies to a released retain.
    vi.advanceTimersByTime(THREAD_DETAIL_NAVIGATION_RETAIN_MS);
    expect(refCount(threadA)).toBe(1);
    releaseView();
    expect(refCount(threadA)).toBe(0);

    // A later navigation to the same thread takes a fresh retain.
    prewarmThreadDetailSubscription(environmentId, threadA);
    expect(refCount(threadA)).toBe(1);
  });

  it("drops superseded navigation retains when the route settles on another thread or leaves", () => {
    prewarmThreadDetailSubscription(environmentId, threadA);
    prewarmThreadDetailSubscription(environmentId, threadB);

    releaseThreadDetailPrewarmsExcept({ environmentId, threadId: threadB });
    expect(refCount(threadA)).toBe(0);
    expect(refCount(threadB)).toBe(1);

    releaseThreadDetailPrewarmsExcept(null);
    expect(refCount(threadB)).toBe(0);
  });

  it("treats a failing retain as advisory", () => {
    supervisor.retain.mockImplementationOnce(() => {
      throw new Error("no supervisor");
    });

    expect(() => prewarmThreadDetailSubscription(environmentId, threadA)).not.toThrow();
    // Nothing was recorded, so the next navigation retries.
    prewarmThreadDetailSubscription(environmentId, threadA);
    expect(refCount(threadA)).toBe(1);
  });
});

describe("thread route subscription lifecycle", () => {
  it("transfers one Desktop lease from the navigation to the mounted view", () => {
    prewarmThreadDetailSubscription(environmentId, threadA);
    expect(supervisor.desktop).not.toHaveBeenCalled();
    prewarmRoutedThread(environmentId, threadA);
    prewarmRoutedThread(environmentId, threadA);
    expect(supervisor.desktop).toHaveBeenCalledExactlyOnceWith(environmentId, threadA);
    const release = retainRoutedThreadDesktopScope(environmentId, threadA);
    releaseThreadDetailPrewarm(environmentId, threadA);
    vi.advanceTimersByTime(THREAD_DETAIL_NAVIGATION_RETAIN_MS);
    expect(supervisor.desktop).toHaveBeenCalledOnce();
    const lease = supervisor.desktop.mock.results[0]!.value;
    expect(lease).not.toHaveBeenCalled();
    release();
    expect(lease).toHaveBeenCalledOnce();
  });

  it("gives up a stalled navigation and lets a late view obtain its own lease", () => {
    prewarmRoutedThread(environmentId, threadA);
    vi.advanceTimersByTime(THREAD_DETAIL_NAVIGATION_RETAIN_MS);
    expect(supervisor.desktop.mock.results[0]!.value).toHaveBeenCalledOnce();
    retainRoutedThreadDesktopScope(environmentId, threadA)();
    expect(supervisor.desktop.mock.results[1]!.value).toHaveBeenCalledOnce();
  });

  it("retains in the navigation loader, skips intent preloads, and releases on leave", async () => {
    const { Route } = await import("../routes/_chat.$environmentId.$threadId");
    const options = Route.options as unknown as {
      loader: (input: { params: Record<string, string>; preload: boolean }) => void;
      onEnter: (match: { params: Record<string, string> }) => void;
      onStay: (match: { params: Record<string, string> }) => void;
      onLeave: (match: { params: Record<string, string> }) => void;
    };
    const params = (threadId: ThreadId) => ({ environmentId, threadId });

    options.loader({ params: params(threadA), preload: true });
    expect(supervisor.retain).not.toHaveBeenCalled();
    expect(supervisor.desktop).not.toHaveBeenCalled();

    options.loader({ params: params(threadA), preload: false });
    expect(supervisor.desktop).toHaveBeenCalledExactlyOnceWith(environmentId, threadA);
    options.onEnter({ params: params(threadA) });
    expect(refCount(threadA)).toBe(1);

    // A thread switch before the first view mounted: the superseded retain goes.
    options.loader({ params: params(threadB), preload: false });
    options.onStay({ params: params(threadB) });
    expect(supervisor.desktop.mock.results[0]!.value).toHaveBeenCalledOnce();
    expect(refCount(threadA)).toBe(0);
    expect(refCount(threadB)).toBe(1);

    options.onLeave({ params: params(threadB) });
    expect(supervisor.desktop.mock.results[1]!.value).toHaveBeenCalledOnce();
    expect(refCount(threadB)).toBe(0);
  });
});
