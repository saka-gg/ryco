# Antigravity

Ryco supports Google Antigravity through the Antigravity CLI's official Agent Client Protocol (ACP)
server. Ryco starts `agy acp` for each active Antigravity session, exactly as an ACP editor does:
the CLI you installed, with your own configuration and Google login. Ryco adds no flags, no
environment overrides and no separate profile, and it identifies itself to the agent as Ryco.

Antigravity support is currently marked Early Access and is off until you enable it.

## Install and sign in

Install the [Antigravity CLI](https://antigravity.google/docs/getting-started) on the machine
running the Ryco server, then sign in once with the CLI's own ACP sign-in:

```bash
agy acp --login
```

**Sign in** on the Antigravity instance in **Settings → Providers** runs the same command in a
terminal on the node. Ryco never starts a sign-in on its own: a signed-out CLI makes the provider
show "not signed in" instead of opening a browser.

Then enable **Antigravity** in **Settings → Providers**. If `agy` is not on the server's `PATH`, set
**Binary path**.

## Models and modes

- Models come from the CLI's signed-in account (`session/new`): Gemini and, when the plan includes
  them, Claude and GPT models. Each model is listed once, with its **Thinking Level** (Low, Medium,
  High, and Extra where the model offers it) as the model's effort option, as in the CLI's own
  picker. **Antigravity default** keeps the model a new session starts on. A thread that stored a
  model with its level in the id (`gemini-4-neon-high`, from Ryco 0.1.54) keeps running on that
  model and level.
- The list is the account's: when models are missing, check which Google account `agy` is signed
  in to on that node, then refresh the provider.
- The access mode picks Antigravity's session mode before every turn: **Approval required** runs in
  `default`, **Auto-accept edits** in `accept-edits`, **Auto** in `auto`, and plan turns in `plan`.
  **Full access** stays in `default` and Ryco approves each request once, so the CLI's own
  permission rules are never changed.
- Titles, branch names and commit messages run as short Antigravity sessions of their own.

## Usage limits

When the provider is ready, Ryco reads your quota with `agy usage --json` and shows the weekly and
five-hour windows of each model group under **Usage → Limits**.

## Not supported yet

- Agent Control injection into Antigravity sessions.
- Side questions (Antigravity has no tool-free mode).
- Gemini API key, Gemini Enterprise and Agent Platform sign-in methods: Ryco uses the CLI's
  Google login.
