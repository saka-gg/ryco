Transcripts of `pi --mode rpc` (Pi 1.8.0) against a scripted OpenAI-compatible mock model:
`>>` lines are what Ryco sent, `<<` lines what Pi wrote. Recorded with no real model credentials;
`agent_end` message lists, the system prompt and session paths are trimmed.

- `basic.jsonl`: a plain answer, then one with a thinking block.
- `tools.jsonl`: a bash call approved through Ryco's extension, then a declined `write`.
- `abort-steer.jsonl`: an aborted run, then a run with a mid-run steer.
- `fork.jsonl`: `get_fork_messages`, `fork`, and a prompt in the forked session.
