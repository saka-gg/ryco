export const id = "11111111-1111-4111-8111-111111111111";
const lines = (...rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n");
export const codexFixture = () =>
  lines(
    { type: "session_meta", payload: { id, cwd: "C:\\old\\project" } },
    {
      type: "response_item",
      timestamp: "2026-01-01T00:00:00Z",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Please explain this fixture." }],
      },
    },
    {
      type: "response_item",
      payload: {
        type: "reasoning",
        encrypted_content: "never visible",
        summary: [{ text: "private" }],
      },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        channel: "analysis",
        content: [{ type: "output_text", text: "hidden analysis" }],
      },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        channel: "commentary",
        content: [{ type: "output_text", text: "internal commentary" }],
      },
    },
    {
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        channel: "future-private",
        content: [{ type: "output_text", text: "unknown channel" }],
      },
    },
    { type: "response_item", payload: { type: "function_call_output", output: "tool secret" } },
    {
      type: "response_item",
      timestamp: "2026-01-01T00:01:00Z",
      payload: {
        type: "message",
        role: "assistant",
        channel: "final",
        content: [
          { type: "output_text", text: "A safe answer." },
          { type: "image", data: "binary" },
        ],
      },
    },
  );
export const claudeFixture = () =>
  lines(
    {
      type: "user",
      sessionId: id,
      cwd: "/moved/project",
      uuid: "user",
      parentUuid: null,
      timestamp: "2026-01-01T00:00:00Z",
      message: { content: "Question" },
    },
    { type: "progress", uuid: "progress", parentUuid: "user", data: { secret: "not displayable" } },
    {
      type: "assistant",
      uuid: "branch",
      parentUuid: "progress",
      message: { content: "Abandoned branch", stop_reason: "end_turn" },
    },
    {
      type: "system",
      subtype: "compact_boundary",
      uuid: "compact",
      parentUuid: "progress",
      content: "Internal summary",
    },
    {
      type: "assistant",
      uuid: "answer",
      parentUuid: "compact",
      timestamp: "2026-01-01T00:01:00Z",
      message: {
        content: [
          { type: "thinking", thinking: "private reasoning" },
          { type: "text", text: "Visible answer" },
        ],
        stop_reason: "end_turn",
      },
    },
  );

// Pi sessions (format version 3): a header, then entries linked by `parentId`.
export const piId = "01938a4b-1c2d-7e3f-8a4b-5c6d7e8f9a0b";
export const piFileName = (sessionId = piId) => `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`;
const piHeader = (cwd: string, extra: Record<string, unknown> = {}) => ({
  type: "session",
  version: 3,
  id: piId,
  timestamp: "2026-01-01T00:00:00.000Z",
  cwd,
  ...extra,
});
const piEntry = (
  id: string,
  parentId: string | null,
  rest: Record<string, unknown>,
  timestamp = "2026-01-01T00:00:00.000Z",
) => ({ type: "message", id, parentId, timestamp, ...rest });
const piUser = (id: string, parentId: string | null, text: string, timestamp?: string) =>
  piEntry(
    id,
    parentId,
    { message: { role: "user", content: text, timestamp: 1767225600000 } },
    timestamp,
  );
const piAssistant = (
  id: string,
  parentId: string | null,
  content: unknown[],
  stopReason = "stop",
  timestamp?: string,
) =>
  piEntry(
    id,
    parentId,
    {
      message: {
        role: "assistant",
        content,
        stopReason,
        provider: "anthropic",
        model: "fixture",
        timestamp: 1767225600000,
      },
    },
    timestamp,
  );
export const piFixture = (cwd = "/old/project") =>
  lines(
    piHeader(cwd),
    piEntry("sys00001", null, {
      message: { role: "system", content: "", sections: { preamble: "private prompt" } },
    }),
    piUser("user0001", "sys00001", "Please explain this Pi fixture.", "2026-01-01T00:00:01.000Z"),
    piAssistant(
      "asst0001",
      "user0001",
      [
        { type: "thinking", thinking: "private reasoning" },
        { type: "text", text: "Let me look first." },
        { type: "toolCall", id: "call_1", name: "bash", arguments: { command: "ls" } },
      ],
      "toolUse",
    ),
    piEntry("tool0001", "asst0001", {
      message: {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "bash",
        content: [{ type: "text", text: "tool secret output" }],
        isError: false,
      },
    }),
    { type: "model_change", id: "model001", parentId: "tool0001", provider: "x", modelId: "y" },
    { type: "future_entry", id: "future01", parentId: "model001", data: { anything: true } },
    piAssistant(
      "asst0002",
      "future01",
      [
        { type: "text", text: "A safe Pi answer." },
        { type: "image", data: "binary", mimeType: "image/png" },
      ],
      "stop",
      "2026-01-01T00:01:00.000Z",
    ),
    { type: "label", id: "label001", parentId: "asst0002", targetId: "user0001", label: "mark" },
  );
/** Two branches from the first answer; the file's last entry is on the second one. */
export const piBranchedFixture = () =>
  lines(
    piHeader("/old/project"),
    piUser("q1", null, "First question"),
    piAssistant("a1", "q1", [{ type: "text", text: "First answer" }]),
    { type: "session_info", id: "name-old", parentId: "a1", name: "Abandoned title" },
    piUser("q-old", "name-old", "Abandoned question"),
    piAssistant("a-old", "q-old", [{ type: "text", text: "Abandoned answer" }]),
    { type: "branch_summary", id: "summary", parentId: "a1", fromId: "a-old", summary: "Tried A" },
    piUser("q2", "summary", "Second question"),
    piAssistant("a2", "q2", [{ type: "text", text: "Second answer" }]),
    { type: "session_info", id: "name-new", parentId: "a2", name: "Branch title" },
  );
