import { hostedHubStore } from "@ryco/client-runtime/authorization";
import { EnvironmentId } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { hubAccount } from "../../test/support/hubFixtures.ts";
import type { E2eeTrustClassification } from "../platform/e2eeTrustModel.ts";
import { installFakeHubHost } from "../../test/support/fakeHubHost.ts";
import { configureAuthoritativeNodeTrustSource } from "./authoritativeNodeTrustSource.ts";
import { createNodeTrustStore } from "./nodeTrust.ts";

installFakeHubHost();

const LATCHED: E2eeTrustClassification = { class: "latched" };

const node = { environmentId: EnvironmentId.make("env-1"), nodeId: "node-1" };
const initial = hostedHubStore.getState();

function account(id: string | null): void {
  hostedHubStore.setState({ account: id === null ? null : hubAccount(id) });
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => account("account-1"));
afterEach(() => hostedHubStore.setState(initial));

function publish(classify: () => Promise<E2eeTrustClassification>): void {
  configureAuthoritativeNodeTrustSource({
    hubOrigin: () => "https://hub.example.test",
    classify,
    pairing: () => false,
    identityChanged: () => false,
    subscribe: () => () => undefined,
  });
}

describe("node trust without React", () => {
  it("reads nothing before the first answer and tells its readers once per change", async () => {
    publish(async () => LATCHED);
    const store = createNodeTrustStore({
      targets: () => [node],
      subscribeTargets: () => () => undefined,
    });
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    expect(store.read().size).toBe(0);
    await flush();
    expect(store.read().has("env-1")).toBe(true);
    expect(heard).toHaveBeenCalledOnce();
    stop();
  });

  it("drops an answer that a later change overtook", async () => {
    const answers: Array<(value: E2eeTrustClassification) => void> = [];
    publish(() => new Promise((resolve) => answers.push(resolve)));
    const store = createNodeTrustStore({
      targets: () => [node],
      subscribeTargets: () => () => undefined,
    });
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    await flush();
    account("account-2");
    await flush();
    expect(answers).toHaveLength(2);
    answers[0]!(LATCHED);
    await flush();
    expect(heard).not.toHaveBeenCalled();
    answers[1]!(LATCHED);
    await flush();
    expect(heard).toHaveBeenCalledOnce();
    stop();
  });

  it("publishes nothing to a reader that left while the answer was on its way", async () => {
    const answers: Array<(value: E2eeTrustClassification) => void> = [];
    publish(() => new Promise((resolve) => answers.push(resolve)));
    const store = createNodeTrustStore({
      targets: () => [node],
      subscribeTargets: () => () => undefined,
    });
    const heard = vi.fn();
    store.subscribe(heard)();
    await flush();
    answers[0]?.(LATCHED);
    await flush();
    expect(heard).not.toHaveBeenCalled();
    expect(store.read().size).toBe(0);
  });

  it("forgets one account's trust the moment another signs in", async () => {
    const answers: Array<(value: E2eeTrustClassification) => void> = [];
    publish(() => new Promise((resolve) => answers.push(resolve)));
    const store = createNodeTrustStore({
      targets: () => [node],
      subscribeTargets: () => () => undefined,
    });
    const stop = store.subscribe(() => undefined);
    await flush();
    answers[0]!(LATCHED);
    await flush();
    expect(store.read().get("env-1")).toBe("verified");
    account("account-2");
    expect(store.read().size).toBe(0);
    stop();
  });
});
