/**
 * As much of Codex as the tests need: who is signed in and what is left of the limit, the models,
 * and the side questions it answers.
 */
const efforts = ["low", "medium", "high"].map((reasoningEffort) => ({
  reasoningEffort,
  description: reasoningEffort,
}));
const model = (name: string, isDefault: boolean) => ({
  id: name.toLowerCase(),
  model: name.toLowerCase(),
  displayName: name,
  description: name,
  hidden: false,
  isDefault,
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: efforts,
});

export interface ScratchCodexOptions {
  /** Its account has used up its limit until then. */
  readonly limitResetsAt?: Date;
  /** It has models, and answers side questions with them. */
  readonly answers?: boolean;
}

/**
 * The command. A side question with `[slow]` is answered only after half a minute, one with
 * `[fail]` not at all; every other answer repeats the question and counts the ones before it.
 */
export function codexScript({ limitResetsAt, answers = false }: ScratchCodexOptions): string {
  const replies = {
    initialize: {
      userAgent: "codex/9.9.9",
      codexHome: "/tmp",
      platformFamily: "unix",
      platformOs: "macos",
    },
    "account/read": {
      account: { type: "chatgpt", email: "test@example.com", planType: "pro" },
      requiresOpenaiAuth: true,
    },
    "account/rateLimits/read": {
      rateLimits: {
        limitId: "codex",
        primary: {
          usedPercent: limitResetsAt === undefined ? 10 : 100,
          windowDurationMins: 300,
          resetsAt: Math.floor((limitResetsAt?.getTime() ?? Date.now() + 3_600_000) / 1000),
        },
        ...(limitResetsAt === undefined ? {} : { rateLimitReachedType: "rate_limit_reached" }),
      },
    },
    "model/list": {
      data: answers ? [model("GPT-Side", true), model("GPT-Aside", false)] : [],
      nextCursor: null,
    },
    "skills/list": { data: [] },
  };
  return `#!${process.execPath}
const replies = ${JSON.stringify(replies)};
if (process.argv.includes("--version")) {
  console.log("codex-cli 9.9.9");
  process.exit(0);
}
const after = (flag) => process.argv[process.argv.indexOf(flag) + 1];
function answer(prompt) {
  // The last line of the prompt; \`buildSideQuestionPrompt\` writes it.
  const { question, history = [], context = "" } = JSON.parse(prompt.trim().split("\\n").at(-1));
  if (question.includes("[fail]")) {
    console.error("The model is not available.");
    process.exit(1);
  }
  const text = [
    "**You asked:** " + question,
    "",
    "- Model: \`" + after("--model") + "\`",
    "- Questions before this one: " + history.length,
    "- The chat has " + (context.length > 0 ? "finished replies" : "no finished reply"),
  ].join("\\n");
  setTimeout(() => {
    require("node:fs").writeFileSync(
      after("--output-last-message"), JSON.stringify({ answer: text }));
  }, question.includes("[slow]") ? 30_000 : 700);
}
if (process.argv.includes("exec")) {
  let prompt = "";
  process.stdin.on("data", (part) => (prompt += part)).on("end", () => answer(prompt));
} else {
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method } = JSON.parse(line);
    if (id !== undefined) console.log(JSON.stringify({ id, result: replies[method] ?? {} }));
  });
}
`;
}
