# Grok Build

Grok Build runs local agents through `@cursor/sdk`, included with the Ryco server. No separate CLI is required. The provider is in Early Access and starts disabled.

## Sign in

1. Open **Settings → Providers & models** on the node that will run your agent. Enable **Grok Build**.
2. Choose **Sign in** and open the link shown in the terminal. Complete sign-in with an account that has Grok Build access. The same flow works on a remote node.
3. Alternatively, add **CURSOR_API_KEY** to the instance's environment variables and mark it sensitive. The SDK accepts a `grok_` key with the `cli:session` scope or a legacy `crsr_` key. An API key takes precedence over browser sign-in.
4. Refresh the provider and select a model from the account's catalog.

Browser sign-in creates an SDK API key. Ryco keeps the SDK credential file under `~/.cursor/sdk/ryco/`, separately for each instance and backend. To revoke a key, delete it from the account dashboard. If the key expires, sign in again. Only configure an API endpoint you trust with your credentials.

## Upgrading from a CLI

The provider ID remains `cursor` so named instances, environment variables, model preferences and MCP configuration keep their association. Ryco ignores the old agent binary path. The retired `grok` driver, `grok login` and `XAI_API_KEY` do not supply SDK credentials. Sign in again if you used a CLI login.

You can still read earlier threads. The SDK cannot resume a CLI session. Choose Grok Build and start a fresh session with a [context handoff](../context-handoffs.md). New SDK sessions can resume using their own checkpoints.

## Running agents

- Grok Build supports streamed text, reasoning, tool activity, plans, images, cancellation and model changes. Steering interrupts the current turn and sends the follow-up next.
- Restricted sessions request the SDK command sandbox and route approval requests to Ryco. Full access disables the sandbox and allows project configuration. If the sandbox fails to start, check the host's sandbox support and permissions.
- The SDK reads user MCP settings from `~/.cursor/mcp.json` and project settings from `.cursor/mcp.json` in Full access. See [MCP management](./mcp.md).
- Ryco runs text generation in a separate worker with tools disabled. Side questions, native rollback and the old Grok CLI credit meter are unavailable.
