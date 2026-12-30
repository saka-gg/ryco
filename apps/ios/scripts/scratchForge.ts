/**
 * GitHub's CLI for a scratch node, with a file for a forge: `scratchNode.ts` puts it first on the
 * node's PATH as `gh`. It answers what the server asks of the pull requests below, writes down what
 * is sent to it, and reaches no network. What it does not know fails, and `unknown.log` beside the
 * file says what that was.
 *
 * Git's side of it is a bare repository beside the file, with a branch for every open pull request.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { forgeDiff, type ForgeFile } from "./scratchForgeDiff.ts";

/** Ryco takes any host with "github" in its name for one, and this one resolves nowhere. */
const HOST = "github.example.invalid";
const REPOSITORY = "demo/webshop";
export const FORGE_REMOTE = `https://${HOST}/${REPOSITORY}.git`;
const VIEWER = "demo-viewer";
const VERSION = "gh version 2.80.0 (2026-01-01)";

/**
 * What a test can have go wrong until it says otherwise: resolving a thread, running checks again,
 * the lists of issues and pull requests, every fetch, reading a diff, marking a file viewed and
 * sending a review.
 */
export const FORGE_TROUBLES = [
  "resolve",
  "rerun",
  "issues",
  "pulls",
  "fetch",
  "diff",
  "viewed",
  "review",
] as const;
type Trouble = (typeof FORGE_TROUBLES)[number];
/** Refused at once, this many seconds late, or refused only after them. */
export type ForgeTrouble = "refuse" | number | `refuse after ${number}`;

interface Check {
  readonly name: string;
  readonly workflow: string;
  /** Null while it runs. */
  conclusion: "SUCCESS" | "FAILURE" | null;
}

interface Comment {
  readonly id: string;
  readonly author: string;
  readonly body: string;
  readonly createdAt: string;
}

interface Thread {
  readonly id: string;
  readonly path: string;
  readonly line: number | null;
  /** The first line of several. */
  readonly startLine?: number;
  readonly side?: "LEFT" | "RIGHT";
  /** Written on a line the pull request no longer has. */
  readonly isOutdated?: boolean;
  readonly hunk: string;
  resolvedBy: string | null;
  readonly comments: Comment[];
}

/** As a review is sent with it. */
interface ReviewComment {
  readonly path: string;
  readonly line: number;
  readonly start_line?: number;
  readonly side?: "LEFT" | "RIGHT";
  readonly body: string;
}

interface Review extends Comment {
  readonly state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED";
}

interface Commit {
  readonly sha: string;
  readonly title: string;
  readonly files: ReadonlyArray<ForgeFile>;
}

interface Pull {
  readonly number: number;
  title: string;
  body: string;
  readonly author: string;
  readonly head: string;
  readonly base: string;
  headSha: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  readonly isDraft: boolean;
  readonly createdAt: string;
  updatedAt: string;
  /** The only way this one can be merged. */
  readonly mergesBy?: "rebase";
  mergeState: "CLEAN" | "BLOCKED" | "BEHIND" | "DIRTY" | "UNSTABLE";
  labels: ReadonlyArray<string>;
  readonly reviewRequests: string[];
  readonly checks: Check[];
  readonly comments: Comment[];
  readonly threads: Thread[];
  readonly reviews: Review[];
  readonly files: ReadonlyArray<ForgeFile>;
  /** Without them it has the one of its head, with every file. */
  readonly commits?: ReadonlyArray<Commit>;
  /** The files its reader marked. */
  viewed: string[];
}

const LABELS = [
  { name: "bug", color: "d73a4a", description: "Something is broken" },
  { name: "ios", color: "1d76db", description: "The iPhone app" },
  { name: "dependencies", color: "0366d6", description: "Updates a dependency" },
];
function changed(path: string, additions: number, deletions: number): ForgeFile {
  return { path, additions, deletions };
}
const ROUNDING: ReadonlyArray<ForgeFile> = [
  changed("src/prices/read.ts", 30, 9),
  { ...changed("src/receipts/receipt.ts", 6, 2), from: "src/receipt.ts" },
  { path: "assets/receipt.png", additions: 0, deletions: 0, status: "binary" },
  { path: "src/prices/legacyRounding.ts", additions: 0, deletions: 12, status: "deleted" },
];
const BASKET: ReadonlyArray<ForgeFile> = [
  changed("src/basket/store.ts", 40, 10),
  changed("src/basket/expiry.ts", 9, 0),
];
const LARGE_FILE = "src/prices/table.ts";
const LARGE: ReadonlyArray<ForgeFile> = [
  changed(LARGE_FILE, 3600, 400),
  changed("src/prices/read.ts", 30, 9),
];
/** The lower one first. */
const STACK = [55, 56];

const sha = (seed: number) => seed.toString(16).padStart(4, "0").repeat(10);
const BASE_SHA = sha(0xba5e);

function seed(): Pull[] {
  const now = Date.now();
  const before = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  const passing = (): Check[] => [
    { name: "Unit tests", workflow: "CI", conclusion: "SUCCESS" },
    { name: "Lint", workflow: "CI", conclusion: "SUCCESS" },
  ];
  const pull = (
    number: number,
    hoursAgo: number,
    rest: Pick<Pull, "title" | "author" | "head"> & Partial<Pull>,
  ): Pull => ({
    number,
    body: "",
    base: "main",
    headSha: sha(number),
    state: "OPEN",
    isDraft: false,
    createdAt: before(hoursAgo + 30),
    updatedAt: before(hoursAgo),
    mergeState: "CLEAN",
    labels: [],
    reviewRequests: [],
    checks: passing(),
    comments: [],
    threads: [],
    reviews: [],
    files: [changed("src/shop.ts", 18, 4)],
    viewed: [],
    ...rest,
  });
  const comment = (id: string, author: string, body: string, hoursAgo: number): Comment => ({
    id,
    author,
    body,
    createdAt: before(hoursAgo),
  });
  return [
    pull(51, 1, {
      title: "Filter the invoice list by status",
      author: "anna",
      head: "feature/invoice-filter",
      labels: ["ios"],
      reviewRequests: [VIEWER],
      body: [
        "Adds a **status filter** to the invoice list.",
        "",
        "- Open, paid and overdue",
        "- The choice is kept until the app closes",
        "",
        "```ts",
        "const shown = invoices.filter((entry) => entry.status === status);",
        "```",
        "",
        "See [the design](https://example.invalid/design) for the empty state.",
      ].join("\n"),
      comments: [comment("IC_1", "ben", "Looks good on a small screen too.", 5)],
      threads: [
        {
          id: "PRRT_1",
          path: "src/invoices/filter.ts",
          line: 24,
          hunk: "@@ -20,4 +20,6 @@ export function filter() {\n const all = invoices();\n+const shown = all.filter(byStatus);\n+return shown;",
          resolvedBy: null,
          comments: [
            comment("PRRC_1", "ben", "Should an unknown status be listed under **Open**?", 4),
            comment("PRRC_2", "anna", "Good question. It is hidden at the moment.", 3),
          ],
        },
      ],
      reviews: [{ ...comment("PRR_1", "ben", "", 4), state: "COMMENTED" }],
      files: [
        changed("src/invoices/filter.ts", 42, 6),
        changed("src/invoices/InvoiceList.tsx", 31, 12),
        { path: "test/invoices/filter.test.ts", additions: 58, deletions: 0, status: "added" },
      ],
    }),
    pull(52, 2, {
      title: "Retry exports that failed",
      author: VIEWER,
      head: "fix/export-retry",
      labels: ["bug"],
      mergeState: "BLOCKED",
      checks: [
        { name: "Unit tests", workflow: "CI", conclusion: "FAILURE" },
        { name: "Lint", workflow: "CI", conclusion: "SUCCESS" },
        { name: "Preview", workflow: "Deploy", conclusion: null },
      ],
      reviews: [
        {
          ...comment("PRR_2", "anna", "The second attempt has no delay.", 6),
          state: "CHANGES_REQUESTED",
        },
      ],
    }),
    pull(53, 8, {
      title: "Receipts in the dark appearance",
      author: VIEWER,
      head: "feature/dark-receipts",
      isDraft: true,
      mergeState: "BLOCKED",
    }),
    pull(54, 3, {
      title: "Update the image library",
      author: "ben",
      head: "chore/image-library",
      mergesBy: "rebase",
      labels: ["dependencies"],
      body: "Smaller thumbnails, same quality.",
      reviews: [{ ...comment("PRR_3", "anna", "", 7), state: "APPROVED" }],
    }),
    pull(55, 20, {
      title: "Read prices from the new table",
      author: "anna",
      head: "feature/price-table",
    }),
    pull(56, 19, {
      title: "Show prices per region",
      author: "anna",
      head: "feature/price-region",
      base: "feature/price-table",
    }),
    pull(57, 26, {
      title: "Explain in the checkout why a voucher was refused, with the date it ran out",
      author: "ben",
      head: "feature/voucher-reasons-in-the-checkout",
      mergeState: "BEHIND",
      labels: ["ios", "bug"],
    }),
    pull(58, 30, {
      title: "Round prices to whole cents",
      author: "anna",
      head: "feature/round-prices",
      files: ROUNDING,
      commits: [
        { sha: sha(0x581), title: "Round while reading", files: ROUNDING.slice(0, 1) },
        { sha: sha(0x582), title: "Round in the receipt too", files: ROUNDING.slice(1, 3) },
        { sha: sha(58), title: "Drop the old helper", files: ROUNDING.slice(3) },
      ],
    }),
    pull(59, 31, {
      title: "Keep the basket for a week",
      author: "anna",
      head: "feature/keep-basket",
      files: BASKET,
      threads: [
        {
          id: "PRRT_59_1",
          path: "src/basket/store.ts",
          line: 26,
          startLine: 24,
          hunk: "",
          resolvedBy: null,
          comments: [comment("PRRC_59_1", "ben", "What happens after a **week**?", 5)],
        },
        {
          id: "PRRT_59_2",
          path: "src/basket/store.ts",
          line: 21,
          side: "LEFT",
          hunk: "",
          resolvedBy: "anna",
          comments: [comment("PRRC_59_2", "ben", "This one can go.", 6)],
        },
        {
          id: "PRRT_59_3",
          path: "src/basket/store.ts",
          line: null,
          isOutdated: true,
          hunk: "@@ -90,2 +90,2 @@\n const old = 1;\n+const kept = 2;",
          resolvedBy: null,
          comments: [comment("PRRC_59_3", "ben", "Written before the last push.", 9)],
        },
      ],
    }),
    pull(60, 32, {
      title: "Send the receipt by mail",
      author: "ben",
      head: "feature/mail-receipt",
      files: BASKET,
    }),
    pull(61, 33, {
      title: "Move every price into one table",
      author: "ben",
      head: "feature/one-price-table",
      files: LARGE,
      threads: Array.from({ length: 40 }, (_, index) => ({
        id: `PRRT_61_${index}`,
        path: LARGE_FILE,
        // The first added line of a hunk, further and further down.
        line: 21 + index * 5 * 64,
        hunk: "",
        resolvedBy: null,
        comments: [comment(`PRRC_61_${index}`, "anna", `Remark ${index + 1} on the table.`, 40)],
      })),
    }),
    pull(41, 90, {
      title: "Sort the invoices by date",
      author: "anna",
      head: "feature/invoice-sort",
      state: "MERGED",
    }),
    pull(40, 95, {
      title: "Try another font",
      author: "ben",
      head: "try/font",
      state: "CLOSED",
    }),
    // Enough to see how a long list scrolls.
    ...Array.from({ length: 300 }, (_, index) =>
      pull(1000 + index, 200 + index, {
        title: `Earlier change ${index + 1}`,
        author: index % 2 === 0 ? "anna" : "ben",
        head: `earlier/${index + 1}`,
        state: "MERGED",
      }),
    ),
  ];
}

/** Newest first. More than a list reads at once, so that an old one takes a search. */
const ISSUES = [
  "Vouchers from last year are refused without a reason",
  "The invoice list forgets its filter when the app closes",
  "Receipts print with the wrong date in countries that write the day first, and the total moves to a second page",
  ...Array.from({ length: 140 }, (_, index) => `Report ${140 - index} from the shop floor`),
  "The very first order cannot be opened",
].map((title, index) => ({ number: 500 - index, title, ageHours: 2 + index * 5 }));

function issueRow({ number, title, ageHours }: (typeof ISSUES)[number]) {
  const at = new Date(Date.now() - ageHours * 3_600_000).toISOString();
  return {
    __typename: "Issue",
    repository: { nameWithOwner: REPOSITORY },
    number,
    title,
    url: `https://${HOST}/${REPOSITORY}/issues/${number}`,
    state: "OPEN",
    createdAt: at,
    updatedAt: at,
    author: actor(number % 2 === 0 ? "anna" : "ben"),
    labels: { nodes: [] },
    assignees: { nodes: [] },
    comments: { totalCount: 0 },
  };
}

/**
 * Git's helper for the project's remote (`remote.origin.vcs`). The remote keeps its address, which
 * is how the server knows the host, and is served from the folder beside the forge's file.
 */
const REMOTE_HELPER = `#!/bin/sh
while read -r line; do
  case "$line" in
    capabilities) printf 'connect\\n\\n' ;;
    "connect git-upload-pack")
      trouble=$(cat "$forge/trouble-fetch" 2>/dev/null)
      case "$trouble" in
        "") ;;
        refuse*)
          [ "$trouble" = refuse ] || sleep "$(echo "$trouble" | tr -cd 0-9)"
          echo "fatal: The server is busy. Try again in a minute." >&2
          exit 1
          ;;
        *) sleep "$trouble" ;;
      esac
      echo
      exec git-upload-pack "$forge/remote.git"
      ;;
    "connect "*) echo fallback ;;
    *) exit 1 ;;
  esac
done
`;

/** Has something go wrong from now on. Null ends it. */
export function setForgeTrouble(
  directory: string,
  what: string,
  trouble: ForgeTrouble | null,
): void {
  if (!FORGE_TROUBLES.some((known) => known === what)) throw new Error(`No such trouble: ${what}`);
  const place = path.join(directory, `trouble-${what}`);
  if (trouble === null) fs.rmSync(place, { force: true });
  else fs.writeFileSync(place, String(trouble));
}

/** Makes the project a checkout of the forge's repository. */
export function publishToScratchForge(directory: string, project: string, env: NodeJS.ProcessEnv) {
  const remote = path.join(directory, "remote.git");
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", [...args], { env, encoding: "utf8" }).trim();
  const inProject = (...args: ReadonlyArray<string>) => git("-C", project, ...args);
  inProject("checkout", "--quiet", "-B", "main");
  git("clone", "--quiet", "--bare", project, remote);
  const head = inProject("rev-parse", "HEAD");
  const refs = seed()
    .filter((pull) => pull.state === "OPEN")
    .flatMap((pull) => [`refs/heads/${pull.head}`, `refs/pull/${pull.number}/head`]);
  for (const ref of refs) git("-C", remote, "update-ref", ref, head);
  fs.writeFileSync(
    path.join(directory, "bin/git-remote-scratch"),
    REMOTE_HELPER.replace("\n", `\nforge=${JSON.stringify(directory)}\n`),
    { mode: 0o755 },
  );
  inProject("config", "remote.origin.vcs", "scratch");
  inProject("fetch", "--quiet", "origin");
  inProject("branch", "--quiet", "--set-upstream-to=origin/main", "main");
}

/** Puts `gh` and its forge into this folder. Returns the environment that makes a node use it. */
export function writeScratchForge(directory: string): NodeJS.ProcessEnv {
  const bin = path.join(directory, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(directory, "forge.json"), JSON.stringify(seed()));
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/bin/sh\nexport RYCO_SCRATCH_FORGE=${JSON.stringify(directory)}\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(import.meta.filename)} "$@"\n`,
    { mode: 0o755 },
  );
  // The server takes its PATH from a login shell, which starts from the system's.
  const home = path.join(directory, "home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, ".bash_profile"),
    `export PATH=${JSON.stringify(bin)}:"$PATH"\n`,
  );
  return {
    HOME: home,
    SHELL: "/bin/bash",
    PATH: [bin, process.env["PATH"]].join(path.delimiter),
    GH_CONFIG_DIR: path.join(directory, "config"),
    // Whoever is signed in on this Mac stays out of it.
    GH_TOKEN: undefined,
    GITHUB_TOKEN: undefined,
    GH_ENTERPRISE_TOKEN: undefined,
    GITHUB_ENTERPRISE_TOKEN: undefined,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
}

const url = (pull: Pull) => `https://${HOST}/${REPOSITORY}/pull/${pull.number}`;
const association = (login: string) => (login === VIEWER ? "MEMBER" : "CONTRIBUTOR");
const labelsOf = (pull: Pull) => LABELS.filter((label) => pull.labels.includes(label.name));
const actor = (login: string) => ({ __typename: "User", login, avatarUrl: null });
/** Of the run and the job, as in the address of a real one. */
const checkUrl = (pull: Pull, check: Check, index: number) =>
  `https://${HOST}/${REPOSITORY}/actions/runs/${check.workflow === "CI" ? "" : "9"}${pull.number}/job/${pull.number * 10 + index}`;
const commitsOf = (pull: Pull): ReadonlyArray<Commit> =>
  pull.commits?.map((commit) =>
    // The last one is the head, also after a push.
    commit === pull.commits?.at(-1) ? { ...commit, sha: pull.headSha } : commit,
  ) ?? [{ sha: pull.headSha, title: pull.title, files: pull.files }];
const sum = (pull: Pull, column: "additions" | "deletions") =>
  pull.files.reduce((total, file) => total + file[column], 0);

function reviewDecision(pull: Pull): string {
  const last = pull.reviews.findLast((review) => review.state !== "COMMENTED");
  return last?.state ?? "REVIEW_REQUIRED";
}

/** What every answer about a pull request has. */
function core(pull: Pull) {
  const over = pull.state === "OPEN" ? null : pull.updatedAt;
  return {
    id: `PR_${pull.number}`,
    number: pull.number,
    title: pull.title,
    url: url(pull),
    baseRefName: pull.base,
    baseRefOid: BASE_SHA,
    headRefName: pull.head,
    headRefOid: pull.headSha,
    mergeable: pull.mergeState === "DIRTY" ? "CONFLICTING" : "MERGEABLE",
    mergeStateStatus: pull.mergeState,
    state: pull.state,
    isDraft: pull.isDraft,
    isCrossRepository: false,
    createdAt: pull.createdAt,
    updatedAt: pull.updatedAt,
    closedAt: over,
    mergedAt: pull.state === "MERGED" ? over : null,
    reviewDecision: reviewDecision(pull),
    additions: sum(pull, "additions"),
    deletions: sum(pull, "deletions"),
    changedFiles: pull.files.length,
    headRepository: { nameWithOwner: REPOSITORY },
    headRepositoryOwner: { login: REPOSITORY.split("/")[0] },
  };
}

const checkRun = (pull: Pull, check: Check, index: number) => ({
  __typename: "CheckRun",
  name: check.name,
  status: check.conclusion === null ? "IN_PROGRESS" : "COMPLETED",
  conclusion: check.conclusion,
  startedAt: pull.createdAt,
  completedAt: check.conclusion === null ? null : pull.updatedAt,
  detailsUrl: checkUrl(pull, check, index),
});

/** `gh pr view` and `gh pr list`. */
function forCommand(pull: Pull) {
  return {
    ...core(pull),
    author: { login: pull.author },
    assignees: [],
    labels: labelsOf(pull),
    body: pull.body,
    mergedBy: null,
    autoMergeRequest: null,
    comments: pull.comments.map((entry) => ({
      ...entry,
      author: { login: entry.author },
      authorAssociation: association(entry.author),
      reactionGroups: [],
    })),
    reviews: pull.reviews.map((entry) => ({
      ...entry,
      author: { login: entry.author },
      authorAssociation: association(entry.author),
      submittedAt: entry.createdAt,
      reactionGroups: [],
    })),
    latestReviews: pull.reviews.map((entry) => ({
      author: { login: entry.author },
      state: entry.state,
      submittedAt: entry.createdAt,
    })),
    reviewRequests: pull.reviewRequests.map((login) => ({ __typename: "User", login })),
    commits: commitsOf(pull).map((commit) => ({
      oid: commit.sha,
      messageHeadline: commit.title,
      committedDate: pull.createdAt,
      authors: [{ login: pull.author, name: pull.author }],
    })),
    files: pull.files.map(({ path, additions, deletions }) => ({ path, additions, deletions })),
    statusCheckRollup: pull.checks.map((check, index) => ({
      ...checkRun(pull, check, index),
      workflowName: check.workflow,
    })),
  };
}

const stackOf = (pull: Pull, pulls: ReadonlyArray<Pull>) => {
  const position = STACK.indexOf(pull.number) + 1;
  if (position === 0) return { stackEntry: null, stack: null };
  const nodes = STACK.flatMap((number, index) => {
    const layer = pulls.find((entry) => entry.number === number);
    return layer === undefined ? [] : [{ position: index + 1, pullRequest: core(layer) }];
  });
  return {
    stackEntry: { position },
    stack: {
      number: 7,
      size: STACK.length,
      baseRefName: "main",
      entries: {
        totalCount: STACK.length,
        nodes,
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
  };
};

/** A row of a list. More than its own fields would not be read as one. */
function forRow(pull: Pull, pulls: ReadonlyArray<Pull>) {
  const contexts = pull.checks.map((check, index) => ({
    ...checkRun(pull, check, index),
    isRequired: check.workflow === "CI",
    checkSuite: { workflowRun: { workflow: { name: check.workflow } } },
  }));
  const count = (state: string, conclusion: Check["conclusion"]) => ({
    state,
    count: pull.checks.filter((check) => check.conclusion === conclusion).length,
  });
  return {
    ...core(pull),
    ...stackOf(pull, pulls),
    author: actor(pull.author),
    assignees: { nodes: [] },
    labels: { nodes: labelsOf(pull) },
    comments: {
      totalCount: pull.comments.length,
      nodes: pull.comments.slice(-1).map((entry) => ({ updatedAt: entry.createdAt })),
    },
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: {
              contexts: {
                nodes: contexts,
                pageInfo: { hasNextPage: false, endCursor: null },
                checkRunCountsByState: [
                  count("SUCCESS", "SUCCESS"),
                  count("FAILURE", "FAILURE"),
                  count("IN_PROGRESS", null),
                ],
                statusContextCountsByState: [],
              },
            },
          },
        },
      ],
    },
  };
}

/** Everything the server's documents select of one pull request, whichever of it one asks for. */
function forGraph(pull: Pull, pulls: ReadonlyArray<Pull>) {
  const common = (entry: Comment) => ({
    author: actor(entry.author),
    authorAssociation: association(entry.author),
    body: entry.body,
    createdAt: entry.createdAt,
    updatedAt: entry.createdAt,
    url: `${url(pull)}#${entry.id}`,
    isMinimized: false,
    viewerCanUpdate: entry.author === VIEWER,
    viewerCanDelete: entry.author === VIEWER,
    reactionGroups: [],
  });
  const timeline = [
    ...commitsOf(pull).map((commit, index) => ({
      __typename: "PullRequestCommit",
      id: `PRC_${pull.number}${index === 0 ? "" : `_${index}`}`,
      createdAt: pull.createdAt,
      commit: {
        oid: commit.sha,
        abbreviatedOid: commit.sha.slice(0, 7),
        messageHeadline: commit.title,
        messageBody: "",
        committedDate: pull.createdAt,
        author: { name: pull.author, user: actor(pull.author) },
        statusCheckRollup: null,
      },
    })),
    ...pull.comments.map((entry) => ({
      __typename: "IssueComment",
      id: entry.id,
      ...common(entry),
    })),
    ...pull.reviews.map((entry) => ({
      __typename: "PullRequestReview",
      id: entry.id,
      ...common(entry),
      submittedAt: entry.createdAt,
      state: entry.state,
    })),
  ].toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
  return {
    ...forRow(pull, pulls),
    locked: false,
    viewerDidAuthor: pull.author === VIEWER,
    viewerCanUpdate: true,
    viewerCanUpdateBranch: pull.mergeState === "BEHIND",
    viewerCanEnableAutoMerge: false,
    viewerCanDisableAutoMerge: false,
    pendingReviews: { nodes: [] },
    // Only the fingerprint and the search for a started review read these.
    reviews: { totalCount: pull.reviews.length, nodes: [] },
    timelineItems: {
      pageInfo: { hasPreviousPage: false, startCursor: null },
      nodes: timeline,
    },
    reviewThreads: {
      totalCount: pull.threads.length,
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: pull.threads.map((thread) => ({
        id: thread.id,
        path: thread.path,
        line: thread.line,
        startLine: thread.startLine ?? null,
        originalLine: thread.line ?? 90,
        originalStartLine: thread.startLine ?? null,
        diffSide: thread.side ?? "RIGHT",
        startDiffSide: thread.startLine === undefined ? null : (thread.side ?? "RIGHT"),
        subjectType: "LINE",
        isResolved: thread.resolvedBy !== null,
        isOutdated: thread.isOutdated ?? false,
        resolvedBy: thread.resolvedBy === null ? null : { login: thread.resolvedBy },
        viewerCanReply: true,
        viewerCanResolve: thread.resolvedBy === null,
        viewerCanUnresolve: thread.resolvedBy !== null,
        comments: {
          totalCount: thread.comments.length,
          nodes: thread.comments.map((entry) => ({
            id: entry.id,
            ...common(entry),
            diffHunk: thread.hunk,
            state: "SUBMITTED",
            pullRequestReview: null,
            originalCommit: { oid: pull.headSha },
          })),
        },
      })),
    },
  };
}

class Unknown extends Error {}

/** Does what the test asked for with {@link setForgeTrouble}. */
function meetTrouble(what: Trouble): void {
  let trouble: string;
  try {
    trouble = fs.readFileSync(path.join(directory, `trouble-${what}`), "utf8");
  } catch {
    return;
  }
  const seconds = Number(trouble.replace(/^refuse(?: after )?/u, ""));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
  if (trouble.startsWith("refuse")) {
    throw new Error("HTTP 502: The server is busy. Try again in a minute.");
  }
}

const directory = process.env["RYCO_SCRATCH_FORGE"] ?? "";
const file = path.join(directory, "forge.json");
const load = () => JSON.parse(fs.readFileSync(file, "utf8")) as Pull[];
/** Whole or not at all: another `gh` may be reading. */
function save(pulls: ReadonlyArray<Pull>): void {
  const next = `${file}.${process.pid}`;
  fs.writeFileSync(next, JSON.stringify(pulls));
  fs.renameSync(next, file);
}

function change(pulls: ReadonlyArray<Pull>, pull: Pull): void {
  pull.updatedAt = new Date().toISOString();
  save(pulls);
}

/** A number, an address or a branch. */
function find(pulls: ReadonlyArray<Pull>, reference: string | number): Pull {
  const number = Number(/(?:^|\/pull\/)(\d+)$/u.exec(String(reference))?.[1]);
  const pull = pulls.find((entry) => entry.number === number || entry.head === reference);
  if (pull === undefined) throw new Unknown(`no pull request ${reference}`);
  return pull;
}

function said(prefix: string, body: string): Comment {
  return {
    id: `${prefix}_${Date.now()}`,
    author: VIEWER,
    body,
    createdAt: new Date().toISOString(),
  };
}

type Variables = Readonly<Record<string, unknown>>;

function matches(pull: Pull, query: string): boolean {
  return query.split(/\s+/u).every((term) => {
    switch (term) {
      case "author:@me":
        return pull.author === VIEWER;
      case "review-requested:@me":
      case "user-review-requested:@me":
        return pull.reviewRequests.includes(VIEWER);
      case "assignee:@me":
      case "mentions:@me":
        return false;
      case "involves:@me":
        return pull.author === VIEWER || pull.reviewRequests.includes(VIEWER);
      case "state:open":
        return pull.state === "OPEN";
      case "state:closed":
        return pull.state !== "OPEN";
      case "is:merged":
        return pull.state === "MERGED";
      default:
        return true;
    }
  });
}

function page(
  pulls: ReadonlyArray<Pull>,
  found: ReadonlyArray<Pull>,
  variables: Variables,
): unknown {
  const start = Number(variables["after"] ?? 0);
  const end = start + Number(variables["first"] ?? 30);
  return {
    pageInfo: { hasNextPage: end < found.length, endCursor: String(end) },
    nodes: found.slice(start, end).map((pull) => forRow(pull, pulls)),
  };
}

/** GitHub's GraphQL, as far as the server's own documents go. */
function graph(query: string, variables: Variables): unknown {
  const pulls = load();
  const threadOf = (id: unknown) => {
    for (const pull of pulls) {
      const thread = pull.threads.find((entry) => entry.id === id);
      if (thread !== undefined) return { pull, thread };
    }
    throw new Unknown(`no review thread ${String(id)}`);
  };
  if (query.includes("addPullRequestReviewThreadReply")) {
    const { pull, thread } = threadOf(variables["threadId"]);
    const reply = said("PRRC", String(variables["body"]));
    thread.comments.push(reply);
    change(pulls, pull);
    return { addPullRequestReviewThreadReply: { comment: { id: reply.id } } };
  }
  if (query.includes("esolveReviewThread(")) {
    meetTrouble("resolve");
    const { pull, thread } = threadOf(variables["threadId"]);
    const undo = query.includes("unresolveReviewThread");
    thread.resolvedBy = undo ? null : VIEWER;
    change(pulls, pull);
    const answer = {
      thread: {
        id: thread.id,
        isResolved: !undo,
        resolvedBy: undo ? null : { login: VIEWER },
      },
    };
    return undo ? { unresolveReviewThread: answer } : { resolveReviewThread: answer };
  }
  if (query.includes("updatePullRequestBranch")) {
    const pull = find(pulls, String(variables["pullRequestId"]).replace("PR_", ""));
    if (variables["expectedHeadOid"] !== pull.headSha) throw new Error("The head changed.");
    pull.headSha = sha(pull.number + 0x1000);
    pull.mergeState = "CLEAN";
    change(pulls, pull);
    return { updatePullRequestBranch: { pullRequest: core(pull) } };
  }
  if (query.includes("arkFileAsViewed")) {
    meetTrouble("viewed");
    const pull = find(pulls, String(variables["id"]).replace("PR_", ""));
    const undo = query.includes("unmarkFileAsViewed");
    pull.viewed = pull.viewed.filter((entry) => entry !== variables["path"]);
    if (!undo) pull.viewed.push(String(variables["path"]));
    // Nobody else learns of it, so it is no change of the pull request.
    save(pulls);
    const answer = { pullRequest: { id: `PR_${pull.number}`, headRefOid: pull.headSha } };
    return undo ? { unmarkFileAsViewed: answer } : { markFileAsViewed: answer };
  }
  if (query.includes("mutation")) throw new Unknown("mutation");
  if (query.includes("viewerViewedState")) {
    const pull = find(pulls, String(variables["id"]).replace("PR_", ""));
    return {
      node: {
        headRefOid: pull.headSha,
        files: {
          nodes: pull.files.map((entry) => ({
            path: entry.path,
            viewerViewedState: pull.viewed.includes(entry.path) ? "VIEWED" : "UNVIEWED",
          })),
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      },
    };
  }
  if (query.includes("node(id: $id)")) {
    const { pull, thread } = threadOf(variables["id"]);
    const node = forGraph(pull, pulls).reviewThreads.nodes.find((entry) => entry.id === thread.id);
    return {
      node: {
        __typename: "PullRequestReviewThread",
        ...node,
        pullRequest: { number: pull.number, repository: { nameWithOwner: REPOSITORY } },
      },
    };
  }
  if (/nodes\(ids: ?\$ids\)/u.test(query)) return { nodes: [] };
  // GitHub searches pull requests as issues too: the words tell them apart.
  const searchesPulls = String(variables["q"] ?? "")
    .split(/\s+/u)
    .includes("type:pr");
  if (query.includes("issues(") || (query.includes("search(") && !searchesPulls)) {
    meetTrouble("issues");
    const words = String(variables["q"] ?? "")
      .toLowerCase()
      .split(/\s+/u)
      .filter((word) => word !== "" && !word.includes(":"));
    const found = ISSUES.filter((issue) =>
      words.every((word) => issue.title.toLowerCase().includes(word)),
    );
    const start = Number(variables["after"] ?? 0);
    const end = start + Number(variables["first"] ?? 30);
    const connection = {
      pageInfo: { hasNextPage: end < found.length, endCursor: String(end) },
      nodes: found.slice(start, end).map(issueRow),
    };
    return query.includes("issues(")
      ? { repository: { hasIssuesEnabled: true, issues: connection } }
      : { search: connection };
  }
  if (query.includes("search(")) {
    const found = pulls
      .filter((pull) => matches(pull, String(variables["q"])))
      .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    return { viewer: { login: VIEWER }, search: page(pulls, found, variables) };
  }
  if (query.includes("pullRequests(")) {
    meetTrouble("pulls");
    const states = (variables["states"] ?? ["OPEN"]) as ReadonlyArray<string>;
    const found = pulls
      .filter((pull) => states.includes(pull.state))
      .filter((pull) => variables["head"] == null || pull.head === variables["head"])
      .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
    return {
      viewer: { login: VIEWER },
      repository: { pullRequests: page(pulls, found, variables) },
    };
  }
  if (query.includes("PullRequestWatchFingerprints")) {
    return Object.fromEntries(
      Object.keys(variables)
        .filter((name) => /^p\d+$/u.test(name))
        .map((name) => [
          name.replace("p", "w"),
          { pullRequest: forGraph(find(pulls, Number(variables[name])), pulls) },
        ]),
    );
  }
  const summaries = [...query.matchAll(/(pr_(\d+)): pullRequest/gu)];
  if (summaries.length > 0) {
    return {
      repository: Object.fromEntries(
        summaries.map(([, name, number]) => [name, stackOf(find(pulls, Number(number)), pulls)]),
      ),
    };
  }
  if (query.includes("object(oid: $oid)")) {
    const pull = find(pulls, Number(variables["number"]));
    return { repository: { object: forGraph(pull, pulls).commits.nodes[0]?.commit } };
  }
  if (query.includes("pullRequest(number: $number)")) {
    return {
      viewer: { login: VIEWER },
      repository: {
        viewerPermission: "WRITE",
        pullRequest: forGraph(find(pulls, Number(variables["number"])), pulls),
      },
    };
  }
  throw new Unknown("document");
}

/** The value after a flag, or each of them. */
function flags(args: ReadonlyArray<string>, ...names: ReadonlyArray<string>): string[] {
  return args.flatMap((arg, index) => (names.includes(arg) ? [args[index + 1] ?? ""] : []));
}

const input = () => JSON.parse(fs.readFileSync(0, "utf8")) as Record<string, unknown>;

function api(args: ReadonlyArray<string>): unknown {
  if (args[0] === "graphql") {
    if (args.includes("--input")) {
      const { query, variables } = input();
      return { data: graph(String(query), (variables ?? {}) as Variables) };
    }
    const fields = Object.fromEntries(
      flags(args, "-f", "-F").map((field) => {
        const at = field.indexOf("=");
        return [field.slice(0, at), field.slice(at + 1)];
      }),
    );
    return { data: graph(fields["query"] ?? "", fields) };
  }
  const endpoint = args.find((arg) => arg.startsWith("repos/"));
  if (endpoint === undefined) throw new Unknown("endpoint");
  const rest = endpoint.split("/").slice(3).join("/");
  if (rest === "") {
    return {
      allow_merge_commit: true,
      allow_squash_merge: true,
      allow_rebase_merge: true,
      delete_branch_on_merge: false,
    };
  }
  const pulls = load();
  const listed = /^pulls\/(\d+)\/commits\b/u.exec(rest);
  if (listed !== null) {
    return commitsOf(find(pulls, Number(listed[1])))
      .map((commit) => commit.sha)
      .join("\n");
  }
  const one = /^commits\/([0-9a-f]+)$/u.exec(rest);
  if (one !== null) {
    meetTrouble("diff");
    const commit = pulls.flatMap(commitsOf).find((entry) => entry.sha === one[1]);
    if (commit === undefined) throw new Unknown("commit");
    return forgeDiff(commit.files);
  }
  const [, number, action] = /^pulls\/(\d+)\/(merge-async|reviews)$/u.exec(rest) ?? [];
  if (action === "merge-async") {
    const pull = find(pulls, Number(number));
    const asked = input();
    if (asked["sha"] !== pull.headSha) {
      return { status: "failed", details: { message: "The head changed." } };
    }
    if (pull.mergesBy !== undefined && asked["merge_method"] !== pull.mergesBy) {
      return { status: "failed", details: { message: `Merge this one by ${pull.mergesBy}.` } };
    }
    pull.state = "MERGED";
    change(pulls, pull);
    return { status: "merged", details: { message: "Merged", sha: BASE_SHA } };
  }
  if (action === "reviews") {
    meetTrouble("review");
    const pull = find(pulls, Number(number));
    const { event, body, comments = [] } = input();
    const state =
      event === "APPROVE"
        ? "APPROVED"
        : event === "REQUEST_CHANGES"
          ? "CHANGES_REQUESTED"
          : "COMMENTED";
    const review = { ...said("PRR", String(body ?? "")), state } as const;
    pull.reviews.push(review);
    for (const [index, entry] of (comments as ReadonlyArray<ReviewComment>).entries()) {
      pull.threads.push({
        id: `PRRT_${Date.now()}_${index}`,
        path: entry.path,
        line: entry.line,
        ...(entry.start_line === undefined ? {} : { startLine: entry.start_line }),
        side: entry.side ?? "RIGHT",
        hunk: "",
        resolvedBy: null,
        comments: [said(`PRRC_${index}`, entry.body)],
      });
    }
    change(pulls, pull);
    return { node_id: review.id, state, html_url: url(pull) };
  }
  const run = /^actions\/(?:runs\/9?(\d+?)\/rerun-failed-jobs|jobs\/(\d+)\d\/rerun)$/u.exec(rest);
  if (run !== null) {
    meetTrouble("rerun");
    const pull = find(pulls, Number(run[1] ?? run[2]));
    for (const check of pull.checks) if (check.conclusion === "FAILURE") check.conclusion = null;
    change(pulls, pull);
    return {};
  }
  throw new Unknown("endpoint");
}

function answer(args: ReadonlyArray<string>): unknown {
  const reference = args[2] ?? "";
  switch (args.slice(0, 2).join(" ")) {
    case "auth status":
      return {
        hosts: { [HOST]: [{ state: "success", active: true, host: HOST, login: VIEWER }] },
      };
    case "repo view":
      return args.includes("--jq")
        ? "main"
        : {
            nameWithOwner: REPOSITORY,
            url: `https://${HOST}/${REPOSITORY}`,
            sshUrl: `git@${HOST}:${REPOSITORY}.git`,
            defaultBranchRef: { name: "main" },
          };
    case "label list":
      return LABELS;
    case "pr view":
      return forCommand(find(load(), reference));
    case "pr diff":
      meetTrouble("diff");
      return forgeDiff(find(load(), reference).files);
    case "pr list": {
      const [state = "open"] = flags(args, "--state");
      const [head] = flags(args, "--head");
      const words = (flags(args, "--search")[0] ?? "").toLowerCase().split(/\s+/u);
      return load()
        .filter((pull) => words.every((word) => pull.title.toLowerCase().includes(word)))
        .filter((pull) => state === "all" || pull.state === state.toUpperCase())
        .filter((pull) => head === undefined || pull.head === head)
        .slice(0, Number(flags(args, "--limit")[0] ?? 30))
        .map(forCommand);
    }
    case "issue list": {
      meetTrouble("issues");
      const words = (flags(args, "--search")[0] ?? "").toLowerCase().split(/\s+/u);
      return ISSUES.filter((issue) =>
        words.every((word) => issue.title.toLowerCase().includes(word)),
      )
        .slice(0, Number(flags(args, "--limit")[0] ?? 30))
        .map((issue) => ({ ...issueRow(issue), labels: [], assignees: [], comments: [] }));
    }
    case "pr comment": {
      const pulls = load();
      const pull = find(pulls, reference);
      const [source = ""] = flags(args, "--body-file");
      pull.comments.push(said("IC", fs.readFileSync(source, "utf8")));
      change(pulls, pull);
      return "";
    }
    case "pr edit": {
      const pulls = load();
      const pull = find(pulls, reference);
      const [title] = flags(args, "--title");
      const [source] = flags(args, "--body-file");
      const listed = (name: string) => flags(args, name).flatMap((names) => names.split(","));
      const removed = listed("--remove-label");
      if (title !== undefined) pull.title = title;
      if (source !== undefined) pull.body = fs.readFileSync(source, "utf8");
      pull.labels = [...pull.labels, ...listed("--add-label")].filter(
        (label) => !removed.includes(label),
      );
      change(pulls, pull);
      return url(pull);
    }
    default:
      if (args[0] === "--version") return VERSION;
      if (args[0] === "api") return api(args.slice(1));
      throw new Unknown("command");
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  try {
    // Without a token of its own the server asks this command for everything.
    if (args.slice(0, 2).join(" ") === "auth token") throw new Error("no oauth token");
    const output = answer(args);
    process.stdout.write(typeof output === "string" ? `${output}\n` : JSON.stringify(output));
  } catch (error) {
    if (error instanceof Unknown) {
      fs.appendFileSync(
        path.join(directory, "unknown.log"),
        `${error.message}: gh ${args.join(" ")}\n`,
      );
    }
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
