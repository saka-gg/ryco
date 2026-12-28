/**
 * `ryco hub nearby`: agree in this terminal to the app that adds this node to
 * its account (`docs/adding-devices.md`). Loaded by its command only.
 */
import { HubNearbyState, type HubNearbyAction, type HubNearbyRequest } from "@ryco/contracts";
import { Console, Data, Effect } from "effect";
import { Prompt } from "effect/cli";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  HUB_CLI_LIVE_SERVER_TIMEOUT,
  readErrorMessageFromResponse,
  runHubCommand,
  runLiveServerRequest,
} from "./runtime.ts";
import type { CliAuthLocationFlags } from "./serverConfig.ts";

class HubNearbyError extends Data.TaggedError("HubNearbyError")<{ readonly message: string }> {}

const WAIT_SECONDS = 10 * 60;
const FINISH_SECONDS = 10 * 60;

const request = (httpRequest: HttpClientRequest.HttpClientRequest, bearerToken: string) =>
  runLiveServerRequest(
    httpRequest.pipe(HttpClientRequest.acceptJson, HttpClientRequest.bearerToken(bearerToken)),
    HttpClientResponse.matchStatus({
      "2xx": (response) => HttpClientResponse.schemaBodyJson(HubNearbyState)(response),
      orElse: (response) =>
        readErrorMessageFromResponse(response).pipe(
          Effect.flatMap((message) => Effect.fail(new Error(message))),
        ),
    }),
    HUB_CLI_LIVE_SERVER_TIMEOUT,
  );

const read = (origin: string, token: string) =>
  request(HttpClientRequest.get(`${origin}/api/hub/nearby`), token);
const act = (origin: string, token: string, action: HubNearbyAction) =>
  request(
    HttpClientRequest.post(`${origin}/api/hub/nearby`).pipe(
      HttpClientRequest.bodyJsonUnsafe(action),
    ),
    token,
  );

/** Reads the state once a second until `done` answers something, or the time is up. */
const watch = <A>(
  origin: string,
  token: string,
  seconds: number,
  done: (state: HubNearbyState) => A | null,
) =>
  Effect.gen(function* () {
    for (let second = 0; second < seconds; second += 1) {
      const found = done(yield* read(origin, token));
      if (found !== null) return found;
      yield* Effect.sleep(1_000);
    }
    return null;
  });

const unavailableMessage = (availability: HubNearbyState["availability"]): string => {
  switch (availability) {
    case "added":
      return "This device already has a Ryco account. Check it with `ryco hub status`.";
    case "off":
      return "This device may not be found nearby. Turn on “Let your other devices find this one” in its settings, or use `ryco hub enroll`.";
    default:
      return "This device's Hub connector is off. Turn it on with `ryco config set hub true` and restart (or `ryco serve --hub`).";
  }
};

const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

export const runHubNearby = (flags: CliAuthLocationFlags) =>
  Effect.gen(function* () {
    const opened = yield* runHubCommand(
      flags,
      (origin, token) => act(origin, token, { action: "open" }),
      { quietLogs: true },
    );
    if (opened.availability !== "available") {
      return yield* new HubNearbyError({ message: unavailableMessage(opened.availability) });
    }
    yield* Console.log(
      "Open Ryco on a computer of yours on this network that has your account: Home, Add device.\nWaiting for it to ask for this device…",
    );
    const asking = yield* runHubCommand(
      flags,
      (origin, token) =>
        watch(origin, token, WAIT_SECONDS, (state): HubNearbyRequest | null =>
          state.request?.state === "asking" ? state.request : null,
        ),
      { quietLogs: true },
    );
    if (asking === null) {
      yield* Console.log("Nothing asked for this device. Run `ryco hub nearby` to wait again.");
      return;
    }
    yield* Console.log(
      `\n“${asking.name}” (${asking.address}) wants to add this device to its Ryco account.\nIts account can then use this device: files, terminals and agents.\n\n    ${spaced(asking.code)}\n`,
    );
    const accept = yield* Prompt.run(
      Prompt.Confirm({ message: "Does your computer show the same code?", initial: false }),
    );
    yield* runHubCommand(
      flags,
      (origin, token) => act(origin, token, { action: "answer", requestId: asking.id, accept }),
      { quietLogs: true },
    );
    if (!accept) {
      yield* Console.log("Not added.");
      return;
    }
    yield* Console.log("Finish on your computer: choose Add device there.");
    const outcome = yield* runHubCommand(
      flags,
      (origin, token) =>
        watch(origin, token, FINISH_SECONDS, (state) => {
          if (state.availability === "added") return "added";
          const current = state.request?.id === asking.id ? state.request.state : null;
          return current === "adding" || current === "approving" ? null : (current ?? "ended");
        }),
      { quietLogs: true },
    );
    yield* Console.log(
      outcome === "added"
        ? "Added. This device appears on your account's home page."
        : "Not added. Run `ryco hub nearby` to try again.",
    );
  });
