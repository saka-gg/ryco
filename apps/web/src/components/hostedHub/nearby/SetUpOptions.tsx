import { type FormEvent, useId, useState } from "react";

import { connectDesktopSshEnvironment } from "../../../environments/runtime";
import { useHubOrigin } from "../../../hostedHub/hubAccount";
import { errorMessage } from "../../../lib/errorMessage";
import { useSettingsDialogStore } from "../../../settingsDialogStore";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { DEFAULT_HUB_ORIGIN } from "../HostedNodeEnrollment";
import { HubCommandLine } from "../HubCommandLine";
import { HUB_GROUP_CLASS_NAME } from "../shell/HubSection";

export interface SetUpTarget {
  readonly name: string;
  /** What SSH reaches it by: a name of the SSH configuration, or a host. */
  readonly host: string;
  readonly port: number | null;
}

type SshState =
  | { readonly phase: "idle" | "connecting" | "connected" }
  | { readonly phase: "failed"; readonly message: string };

/** What the SSH bridge said, without the names of its own errors. */
const sshFailure = (error: unknown): string => {
  const message = errorMessage(error, "It could not be reached over SSH.")
    .replace(/^Error invoking remote method '[^']+':\s*/u, "")
    .replace(/^(?:Error|Ssh[A-Za-z]+Error):\s*/u, "");
  return message.startsWith("NotFound: ChildProcess.spawn (ssh")
    ? "This computer has no ssh command. Install OpenSSH, or use the command above."
    : message;
};

/**
 * The ways to a computer that this app found but cannot add by itself: with
 * Ryco on it already, or without.
 */
export function SetUpOptions({
  target,
  runsRyco,
  onEnterCode,
}: {
  readonly target: SetUpTarget;
  readonly runsRyco: boolean;
  readonly onEnterCode: () => void;
}) {
  const hubOrigin = useHubOrigin();
  const hub = hubOrigin === "" || hubOrigin === DEFAULT_HUB_ORIGIN ? "" : hubOrigin;
  return (
    <div className="space-y-3 pr-4 pb-4 pl-16">
      <div className={`${HUB_GROUP_CLASS_NAME} p-3.5`}>
        <p className="font-medium text-sm">On your account</p>
        <p className="mt-1 text-muted-foreground text-xs leading-relaxed">
          {runsRyco
            ? `On ${target.name} open Settings → Account in the Ryco app, or run this in a terminal and link it to your account. If it has another account, choose Leave this Hub on its Access page first.`
            : `Run this on ${target.name}. It asks a few questions, installs Ryco and links the computer to your account, so all your devices reach it.`}
        </p>
        <div className="mt-2.5 space-y-2">
          {runsRyco ? (
            <HubCommandLine command="ryco setup" />
          ) : (
            <>
              <HubCommandLine command="npx ryco-cli setup" />
              {hub === "" ? null : (
                <p className="text-muted-foreground text-xs">
                  Your Hub: <span className="select-all font-mono text-foreground">{hub}</span>
                </p>
              )}
            </>
          )}
        </div>
        <Button className="mt-2.5" size="sm" variant="outline" onClick={onEnterCode}>
          Enter the code it shows
        </Button>
      </div>
      {runsRyco ? null : <SshSetUp target={target} />}
    </div>
  );
}

/** The app's own SSH support: it starts Ryco there and connects to it from this computer. */
function SshSetUp({ target }: { readonly target: SetUpTarget }) {
  const userId = useId();
  const [user, setUser] = useState("");
  const [state, setState] = useState<SshState>({ phase: "idle" });
  const connecting = state.phase === "connecting";
  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setState({ phase: "connecting" });
    try {
      await connectDesktopSshEnvironment(
        {
          alias: target.host,
          hostname: target.host,
          username: user.trim() === "" ? null : user.trim(),
          port: target.port,
        },
        { label: target.name },
      );
      setState({ phase: "connected" });
    } catch (error) {
      setState({ phase: "failed", message: sshFailure(error) });
    }
  };
  return (
    <form className={`${HUB_GROUP_CLASS_NAME} p-3.5`} onSubmit={(event) => void connect(event)}>
      <p className="font-medium text-sm">Over SSH, for this computer</p>
      <p className="mt-1 text-muted-foreground text-xs leading-relaxed">
        Ryco starts on {target.name} and this app uses it through your SSH access. It does not join
        your account, so your other devices do not see it.
      </p>
      {state.phase === "connected" ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-success-foreground">
            Connected.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => useSettingsDialogStore.getState().openSettings("devices")}
          >
            Show device
          </Button>
        </div>
      ) : (
        <div className="mt-2.5 flex flex-wrap items-end gap-2">
          <div className="min-w-44">
            <Label htmlFor={userId} className="text-xs">
              User there
            </Label>
            <Input
              id={userId}
              size="sm"
              className="mt-1"
              value={user}
              disabled={connecting}
              placeholder="As in your SSH settings"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setUser(event.currentTarget.value)}
            />
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={connecting}>
            {connecting ? "Setting up…" : "Set up over SSH"}
          </Button>
        </div>
      )}
      {state.phase === "failed" ? (
        <p role="alert" className="mt-2 text-destructive text-xs leading-relaxed">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
