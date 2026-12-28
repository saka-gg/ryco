import { describe, expect, it } from "vite-plus/test";

import { desktopComputerJoinState } from "./desktopComputerJoin.ts";

const signedIn = { status: "ready", accountId: "account-1", localNodeHandle: null } as const;
const quiet = { connectionTurnedOff: false, restartRequired: false };

describe("what the window is told about this computer and the account", () => {
  it("says nothing for a computer that is in the account, or when nobody is signed in", () => {
    expect(
      desktopComputerJoinState({
        ...quiet,
        // An earlier try failed; the computer joined since.
        status: { ...signedIn, nodeId: "node-1", computerProblem: "unreachable" },
      }),
    ).toBeUndefined();
    for (const status of ["signed-out", "unavailable"] as const) {
      expect(
        desktopComputerJoinState({
          status: { status },
          connectionTurnedOff: true,
          restartRequired: true,
        }),
      ).toBeUndefined();
    }
  });

  it("passes on what the claim found", () => {
    for (const problem of [
      "unreachable",
      "removed",
      "environment-taken",
      "key-store",
      "refused",
    ] as const) {
      expect(
        desktopComputerJoinState({
          connectionTurnedOff: true,
          restartRequired: true,
          status: { ...signedIn, nodeId: null, computerProblem: problem },
        }),
      ).toBe(problem);
    }
  });

  it("says that a restart turns the connection on once signing in saved that", () => {
    // The person had turned the connection off; the backend was started without it.
    const status = { ...signedIn, nodeId: null, computerProblem: "connection-off" } as const;
    expect(
      desktopComputerJoinState({ status, connectionTurnedOff: false, restartRequired: true }),
    ).toBe("restart-needed");
    expect(desktopComputerJoinState({ ...quiet, status })).toBe("connection-off");
  });

  it("names a connection the person turned off when nothing was tried", () => {
    const status = { ...signedIn, nodeId: null } as const;
    expect(
      desktopComputerJoinState({ status, connectionTurnedOff: true, restartRequired: false }),
    ).toBe("connection-off");
    // Only waiting for the person's own sign-in: nothing is wrong.
    expect(desktopComputerJoinState({ ...quiet, status })).toBeUndefined();
  });
});
