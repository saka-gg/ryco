# Secret references

A settings value that holds a secret can name it in a secret manager instead. The node
resolves the reference when it needs the value. The value is never written to settings.json, and it
never reaches a client, a log line, a trace, thread state or Agent Control output.

## Reference forms

| Provider    | Form                                                                     | How the node reads it                                                                                 |
| ----------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| 1Password   | `op://vault/item/field`, `op://vault/item/section/field`, `?attribute=…` | `op read --no-newline --cache=false <reference>`                                                      |
| OS keychain | `keychain://service/account` (percent-escape a `/`)                      | macOS: `security find-generic-password -s … -a … -w`; Linux: `secret-tool lookup service … account …` |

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

## Where references are accepted

- **Provider instance environment variables** (Settings → Providers). The registry resolves
  them when it builds the instance, which happens at startup, after a settings change, or when a
  reference recovers.
  - A reference that doesn't resolve leaves only that instance unavailable. The reason reads
    like "Could not read ANTHROPIC_API_KEY from 1Password: …".
  - Other instances and startup itself are unaffected.
  - The instance is built again when a later reconcile runs, or when that reference resolves
    again (for example after the user unlocks 1Password and presses Check).
  - A disabled instance reads nothing.
  - Paths that don't resolve references leave the variable out of the child environment rather
    than passing the reference text. These are MCP config discovery, source layout, and the
    sign-in terminal.
- **Atlassian tokens** (Settings → Source Control: Bitbucket app password, Jira API token).
  - The node resolves them when a request needs them.
  - A failure fails that one request with the provider's message.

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
- **Rotating a secret:** a running provider instance keeps the value it started with. It gets
  the new value when it is next rebuilt (a settings change, or a restart).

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
- `apps/server/src/provider/Layers/ProviderInstanceRegistryLive.secrets.test.ts`: published
  snapshots never contain the value.
- `apps/server/src/serverSettings.test.ts`: settings.json and the client copy keep the reference,
  and the secret store loses the replaced literal.
