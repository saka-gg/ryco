import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createHostServices, HOST_CALL_LIMITS_S, HostServiceTimeout } from "./services.ts";

function setUp() {
  const callService = vi.fn<(id: number, name: string, payload: string) => void>();
  const cancelService = vi.fn<(id: number) => void>();
  return { callService, cancelService, ...createHostServices({ callService, cancelService }) };
}

describe("a host that does not answer", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("fails the call once its time is over, and ignores a late answer", async () => {
    const { services, settle, cancelService } = setUp();
    const outcome = vi.fn();
    void services.storage.get({ key: "one" }).then(outcome, outcome);
    await vi.advanceTimersByTimeAsync(HOST_CALL_LIMITS_S.storage.get! * 1_000);
    expect(outcome).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(outcome).toHaveBeenCalledTimes(1);
    const error = outcome.mock.calls[0]![0];
    expect(error).toBeInstanceOf(HostServiceTimeout);
    expect(error).toMatchObject({ call: "storage.get" });
    expect(cancelService).toHaveBeenCalledTimes(1);
    settle(1, { result: { value: "late" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toHaveBeenCalledTimes(1);
  });

  it("leaves no timer behind once everything was answered", async () => {
    const { services, settle } = setUp();
    const answer = services.storage.get({ key: "one" });
    settle(1, { result: { value: "stored" } });
    expect(await answer).toEqual({ value: "stored" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not count the time the app was suspended", async () => {
    const { services, settle } = setUp();
    const answer = services.storage.get({ key: "one" });
    // On return the clock is an hour ahead, and one timer is due.
    vi.setSystemTime(Date.now() + 3_600_000);
    await vi.advanceTimersByTimeAsync(1_000);
    settle(1, { result: { value: "stored" } });
    expect(await answer).toEqual({ value: "stored" });
  });

  it("waits as long as it takes for a person, an upload and the background time", async () => {
    const { services, cancelService } = setUp();
    const outcome = vi.fn();
    const request = { request: "{}" };
    const calls = [
      services["authorization-browser"].open({
        url: "https://hub.example.test",
        callbackUri: "x:",
      }),
      services.passkeys.get(request),
      services.passkeys.create(request),
      services["background-stay"].hold({}),
      services.attachments.upload({ uploadId: "1", reference: "a", url: "b", headers: {} }),
    ];
    for (const call of calls) void call.then(outcome, outcome);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(outcome).not.toHaveBeenCalled();
    expect(cancelService).not.toHaveBeenCalled();
  });
});

it("never quotes an answer it cannot read", async () => {
  const { services, settle } = setUp();
  const answer = services.secrets.get({ key: "one" });
  settle(1, { result: { value: ["a-stored-token"] } });
  const error = await answer.then(
    () => null,
    (reason: Error) => reason,
  );
  expect(error?.message).toContain("secrets.get");
  expect(error?.message).toContain("value");
  expect(`${error?.message}${String(error?.cause)}`).not.toContain("a-stored-token");
});
