# Secret references

A settings value that holds a secret can name it in a secret manager instead. The node
resolves the reference when it needs the value. The value is never written to settings.json, and it
never reaches a client, a log line, a trace, thread state or Agent Control output.

## Reference forms

| Provider                   | Form                                                                     | How the node reads it                                                                                 |
| -------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| 1Password                  | `op://vault/item/field`, `op://vault/item/section/field`, `?attribute=…` | `op read --no-newline --cache=false <reference>`                                                      |
| OS keychain                | `keychain://service/account` (percent-escape a `/`)                      | macOS: `security find-generic-password -s … -a … -w`; Linux: `secret-tool lookup service … account …` |
| Windows Credential Manager | `wincred://target`                                                       | Windows PowerShell calls `CredReadW` for the generic credential named `target` (Windows only)         |

A value counts as a reference only when the whole of it has one of these forms. Anything else is
a literal. `packages/contracts/src/secretReference.ts` defines the schema (`SecretSettingValue`),
and `@ryco/shared/secretReferences` parses it. Settings keep the reference as a plain string, so
older builds read it as an ordinary value.

Ryco does not use an `env://` form. To use an environment variable, write it as `${NAME}`, the
interpolation that Ryco's own MCP server settings use, so the same thing has only one syntax.

### 1Password authentication

`op` inherits the node's environment:

- **Service account:** set `OP_SERVICE_ACCOUNT_TOKEN` in the node's environment. Use this for
  headless nodes.
- **Desktop app integration:** otherwise `op` uses the 1Password app's CLI integration. Turn on
  Settings → Developer → "Integrate with 1Password CLI" in the app. The app then asks for Touch
  ID, Windows Hello or the account password.
- **Several accounts:** set `OP_ACCOUNT` to choose one.

Ryco never signs in to 1Password and never stores a session token. The node runs one read at a
time, so a single unlock prompt covers the reads queued behind it. A read waits up to 30 seconds
for the prompt to be answered.

When `op` is not on `PATH` (a desktop launch), the node also tries `/opt/homebrew/bin/op`,
`/usr/local/bin/op` and `/usr/bin/op`.

### Windows Credential Manager

`wincred://target` names a generic credential by its target name, as `cmdkey /generic:target`
or Credential Manager → Windows Credentials → "Add a generic credential" stores it. The target
is taken as written and may hold `:` and `/` (`wincred://git:https://github.com`).

- Windows has no command that prints a stored password, so the node runs Windows PowerShell
  (`-NoProfile -NonInteractive -EncodedCommand`) with a short script that calls `CredReadW`
  through P/Invoke and prints the credential blob as base64. The target reaches the script in
  an environment variable, never in the script text.
- The blob is read as UTF-8 when it is valid UTF-8 without NUL bytes (what cross-platform
  libraries write), otherwise as UTF-16LE (what `cmdkey` and the Credential Manager window
  write).
- Credential Manager never prompts. It holds the credentials of the account the node runs as,
  so a node running as a service account cannot read the signed-in user's credentials.
- Only a Windows node reads these references. Elsewhere one fails as `unavailable` and the
  reader is never loaded. A `keychain://` reference on Windows fails pointing at `wincred://`.
- **Not tested live yet.** The reader is covered by unit tests around a fake PowerShell runner
  (`windowsCredentialSecretProvider.test.ts`); it has not been run on a Windows machine.

## Where references are accepted

- **Provider instance environment variables** (Settings → Providers). They are read in the
  background, so an unanswered unlock prompt never delays other instances, settings changes or
  startup (see [Provider instances](#provider-instances)).
- **Atlassian tokens** (Settings → Source Control: Bitbucket app password, Jira API token).
  - The node resolves them when a request needs them.
  - A failure fails that one request with the provider's message.
- **Source-control variables of the node's environment**: `RYCO_BITBUCKET_ACCESS_TOKEN`,
  `RYCO_BITBUCKET_EMAIL`, `RYCO_BITBUCKET_API_TOKEN`, `RYCO_FORGEJO_TOKEN` and the `token` of each
  `RYCO_FORGEJO_INSTANCES` entry (for example `RYCO_FORGEJO_TOKEN=op://Work/Codeberg/token`).
  - The node resolves them when a request needs them; a failure fails that request, naming the
    variable ("Could not read RYCO_FORGEJO_TOKEN from 1Password: …").
  - The auth check behind Settings → Git & pull requests never waits for a prompt: a reference
    still being read shows as pending ("Reading RYCO_FORGEJO_TOKEN from 1Password…") with a
    Check, one that did not resolve as failed with a Retry. Both read the reference on the node
    and rescan once it resolves. A failed reference is not read again just to show the status.
  - `RYCO_BITBUCKET_API_BASE_URL`, `RYCO_FORGEJO_BASE_URL` and `RYCO_FORGEJO_CLI_KEYS_FILE` are
    not secrets and are not resolved. Tokens from `fj`'s own `keys.json` are used as they are.

Paths that don't resolve references leave a provider variable out of the child environment
rather than passing the reference text. These are MCP config discovery, source layout, and the
sign-in terminal.

The settings UI accepts a reference in these fields. It names the provider that resolves it and
checks whether the reference resolves now through `secrets.checkReferences` (owner only). It
checks after you type a reference and when you press Check, but not just because Settings
opened, since a check may raise the unlock prompt on the node.

## Caching and failures

- **Successful reads:** held in memory only, `Redacted`, for two minutes. Concurrent uses of one
  reference share a single read.
- **Failed reads:** never cached. Each failure has a state and a readable message:
  - `locked`: sign in, or set `OP_SERVICE_ACCOUNT_TOKEN`.
  - `denied`: the prompt was dismissed.
  - `notFound`: the item or field is missing, or empty.
  - `unavailable`: the CLI is missing or failed.
  - `timeout`: no answer to the prompt.
  - `invalid`: the text is not a reference this node can read.
- **Fingerprints:** after each successful read the resolver keeps a keyed hash of the value
  (HMAC-SHA-256 under a random key made in memory when the resolver loads, never written or
  logged). A later read that hashes differently is a rotation. The hash means nothing outside
  the process and is never sent to a client.
- **Shared reads:** a read runs on its own, so a caller that goes away (a superseded provider
  instance build, a closed request) never stops `op` while its prompt is open.

## Provider instances

- **Pending:** an enabled instance whose environment holds references is published as
  unavailable with `secretResolution: { state: "pending", variable, reference }` while its
  references are read. Settings shows "Waiting for 1Password on the node to read
  ANTHROPIC_API_KEY." with a Check. Every other instance is built at its normal speed, and later
  settings changes do not wait for the read. Code that needs that one instance before startup
  finished (session recovery) waits for its read alone.
- **Failed:** a reference that does not resolve (including `timeout`, an unanswered prompt)
  leaves the instance unavailable with `secretResolution: { state: "failed", failure, message }`
  and the reason "Could not read ANTHROPIC_API_KEY from 1Password: …". Settings offers Retry,
  which reads the reference again; once it resolves the node builds the instance. Any later
  settings change also retries it.
- **Rotation:** each instance remembers the fingerprint of every value it was built with. When
  a read finds a referenced value changed, the instances built with the old value are rebuilt
  through the registry's hot-reload path (`reconcile`) with the new one, without a restart:
  - **when idle**: the rebuild waits until none of the instance's sessions is starting or
    running a turn, checking again every 15 seconds. A running turn is never cut off. Idle
    sessions are closed and resume on their next turn, as after any settings change.
  - **how a change is noticed** (any read compares fingerprints):
    - on demand: Check or Retry in Settings, and every use after the two-minute cache lapsed
      (an instance being built, a session's MCP server, a forge request);
    - on an auth failure: an instance whose provider reports it is signed out reads its
      references again, at most once every 30 minutes per instance;
    - on a timer: every 30 minutes the resolver reads again the references used in the last
      day whose provider never prompts (a 1Password service account, Windows Credential
      Manager). A reference that could raise an unlock prompt (the 1Password app, a keychain)
      is never read on a timer, so a rotation there is noticed by the first two.

## MCP servers

The MCP servers in each provider's own config files are read by that provider's CLI, not by
Ryco. Resolving a reference there would mean writing the secret into the file, so Ryco doesn't.
For Ryco's own MCP servers, resolve a whole-value reference when the session starts and pass it
to the adapter `Redacted`, as other values are passed. Use `resolveSecretSettingValue` in
`apps/server/src/secrets/secretSettingValue.ts`.

## Redaction tests

- `apps/server/src/secrets/SecretResolver.test.ts`: check results and log lines never contain
  the value, and a failing variable is named without its value.
- `apps/server/src/secrets/onePasswordSecretProvider.test.ts`: uses a fake `op` executable. The
  real CLI is never run.
- `apps/server/src/provider/Layers/ProviderInstanceRegistryLive.secrets.test.ts`: a read held
  open forever leaves every other instance ready; pending, failed and rotation rebuilds publish
  and log no value; a rotation waits for a running turn.
- `apps/server/src/sourceControl/sourceControlEnvironmentSecrets.test.ts`: Bitbucket and
  Forgejo variables given as references report pending and failed, send the resolved token,
  and keep it out of auth status and errors.
- `apps/server/src/secrets/windowsCredentialSecretProvider.test.ts`: uses a fake PowerShell
  runner; Credential Manager is never read.
- `apps/server/src/serverSettings.test.ts`: settings.json and the client copy keep the reference,
  and the secret store loses the replaced literal.
