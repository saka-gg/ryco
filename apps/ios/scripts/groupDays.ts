/**
 * Days with work groups for `busyDay.ts`: the one the approved design shows, one with its limits,
 * and a crowded one.
 */
import { pr, type DayChat, type MachineId } from "./dayChat.ts";

const IPHONE = "Rewrite the app in native Swift";
const LAUNCHER = "Rewrite the launcher in Tauri";
const CHECKOUT = "Sort out the checkout errors";
const PHOTOS = "Import the photo library";

export const GROUPS: ReadonlyArray<DayChat> = [
  {
    ...{ title: IPHONE, project: "mobile", branch: "ios-native", machine: "m5", asks: "[work]" },
    ...{
      ago: 125,
      groupTitle: "Native iPhone app",
      pullRequest: pr(1430, "open", { draft: true }),
    },
  },
  {
    ...{ title: "Build the home screen", project: "mobile", branch: "ios-native/home" },
    ...{ machine: "m5", parent: IPHONE, created: 120, ago: 4 },
    asks: "[approve: Run the home tests on the simulator]",
  },
  {
    ...{ title: "Port the composer", project: "mobile", branch: "ios-native/composer" },
    ...{ machine: "m5", parent: IPHONE, created: 118, ago: 38, asks: "[work]" },
  },
  {
    ...{ title: "Dictation and read aloud", project: "mobile", branch: "ios-native/voice" },
    ...{ machine: "m5", parent: IPHONE, created: 116, ago: 12, asks: "[work]" },
  },
  {
    ...{ title: "Files and previews", project: "mobile", branch: "ios-native/files" },
    ...{
      machine: "m5",
      parent: IPHONE,
      created: 114,
      ago: 61,
      asleep: true,
      pullRequest: pr(1432, "merged"),
    },
  },
  {
    ...{ title: "Share sheet", project: "mobile", branch: "ios-native/share" },
    ...{ machine: "m5", parent: IPHONE, created: 112, ago: 100, asleep: true },
  },
  {
    ...{ title: LAUNCHER, project: "launcher", branch: "feat/tauri", machine: "m5" },
    ...{ asks: "[work]", ago: 14, pullRequest: pr(662, "open") },
  },
  {
    ...{ title: "Test it on Windows", project: "launcher", branch: "check/windows" },
    ...{ machine: "pc", parent: LAUNCHER, created: 13, ago: 6, asks: "[work]" },
  },
  {
    ...{ title: "Validate the Windows build", project: "launcher", branch: "check/build" },
    ...{ machine: "pc", parent: LAUNCHER, created: 12, ago: 3, pullRequest: pr(660, "merged") },
  },
  {
    ...{ title: "Continue the dashboard from the checkpoint", project: "life-dashboard" },
    ...{ branch: "feat/widgets", machine: "m5", asks: "[work]", ago: 0.6 },
  },
  {
    ...{ title: "Which database for the importer?", project: "data-tools", machine: "m4" },
    ...{ branch: "main", ago: 12 },
    asks: "[ask: SQLite in the repository, or the shared Postgres?]",
  },
  {
    ...{ title: "Port the importer to streams", project: "data-tools", branch: "feat/streams" },
    ...{ machine: "m4", failed: true, ago: 20 },
  },
  { title: PHOTOS, project: "mobile", branch: "photos", machine: "m5", created: 70, ago: 10 },
  {
    ...{ title: "Choose the photo format", project: "mobile", branch: "photos/format" },
    ...{ machine: "m5", parent: PHOTOS, created: 68, ago: 9, asks: "[ask: HEIC or JPEG?]" },
  },
  {
    ...{ title: "Pick a cache size", project: "storefront", branch: "photos/cache" },
    ...{ machine: "m5", parent: PHOTOS, created: 66, ago: 2, asks: "[ask: 200 MB or 1 GB?]" },
  },
  {
    ...{ title: "Read the album list", project: "mobile", branch: "photos/albums" },
    ...{ machine: "m5", parent: PHOTOS, created: 64, ago: 30 },
  },
  {
    ...{ title: CHECKOUT, project: "storefront", branch: "fix/checkout", machine: "m5" },
    ...{ created: 330, ago: 181 },
  },
  {
    ...{ title: "Group the errors by cause", project: "storefront", branch: "fix/causes" },
    ...{ machine: "m5", parent: CHECKOUT, created: 325, ago: 190, pullRequest: pr(84, "merged") },
  },
  {
    ...{ title: "Fix the rounding error", project: "storefront", branch: "fix/rounding" },
    ...{ machine: "m5", parent: CHECKOUT, created: 320, ago: 250 },
  },
  {
    ...{ title: "Add a test per cause", project: "storefront", branch: "test/causes" },
    ...{ machine: "m5", parent: CHECKOUT, created: 315, ago: 310 },
  },
  {
    ...{ title: "Tidy the release notes", project: "storefront", branch: "main", machine: "m5" },
    ago: 60,
  },
  {
    ...{ title: "Speed up the product search", project: "storefront", branch: "perf/search" },
    ...{ machine: "m5", ago: 300, pullRequest: pr(91, "open") },
  },
];

const PORT = "Port the Expo app screen by screen";
const MOVE =
  "Move the whole build pipeline from the old server to the new one without a day of downtime";
const SCREENS = [
  ...["Read the old code", "Move the tokens", "Port the thread list", "Port the settings"],
  ...["Swipe actions", "Machine picker", "Pull request rows", "Search", "Archive screen"],
  ...["Usage page", "Task files", "Terminal keys", "Voice input", "Live activity", "Share sheet"],
  ...["Widgets", "Automations", "Machine pairing", "Review comments", "Diff colors"],
  ...["Model picker"],
];

export const GROUP_EDGES: ReadonlyArray<DayChat> = [
  { title: PORT, project: "mobile", branch: "port", machine: "m5", asks: "[work]", ago: 220 },
  ...["Port the composer", "Port the drawer", "Port the terminal"].map((title, index): DayChat => ({
    ...{ title, project: "mobile", branch: `port/open-${index}`, machine: "m5", parent: PORT },
    ...{ created: 200 - index, ago: [9, 26, 51][index]!, asks: "[work]" },
  })),
  ...SCREENS.map((title, index): DayChat => ({
    ...{ title, project: "mobile", branch: `port/${index}`, machine: "m5", parent: PORT },
    ...{ created: 190 - index, ago: 60 + index * 5 },
  })),
  { title: MOVE, project: "infra", branch: "move", machine: "m5", asks: "[work]", ago: 48 },
  {
    ...{ title: "Copy the build cache", project: "infra", branch: "move/cache", machine: "pc" },
    ...{ parent: MOVE, created: 47, ago: 22, asks: "[work]" },
  },
  {
    ...{ title: "Compare the two outputs", project: "storefront", branch: "move/compare" },
    ...{ machine: "m5", parent: MOVE, created: 46, ago: 5, asks: "[work]", temporary: true },
  },
  {
    ...{ title: "Switch the runners", project: "infra", branch: "move/runners", machine: "m5" },
    ...{ parent: MOVE, created: 45, ago: 30, failed: true },
  },
  {
    ...{ title: "Write the checklist", project: "infra", branch: "move/list", machine: "m5" },
    ...{ parent: MOVE, created: 44, ago: 40 },
  },
  {
    ...{ title: "Collect the crash logs", project: "mobile", branch: "crashes", machine: "pc" },
    ago: 130,
  },
];

const CROWD_MACHINES: ReadonlyArray<MachineId> = [
  ...(["m5", "m4", "pc", "studio", "build", "office", "travel"] as const),
];
const CROWD_PROJECTS = ["storefront", "mobile", "launcher"];

/** Twelve groups of four, some over two machines, and twelve chats on their own. */
export const CROWD: ReadonlyArray<DayChat> = [
  ...Array.from({ length: 12 }, (_, group): ReadonlyArray<DayChat> => {
    const name = `Group work ${group + 1}`;
    const machine = CROWD_MACHINES[group % 7]!;
    const project = CROWD_PROJECTS[group % 3]!;
    return [
      { title: name, project, branch: `g${group}`, machine, asks: "[work]", ago: 30 + group * 9 },
      ...["Read", "Build", "Test"].map((step, index): DayChat => ({
        ...{ title: `${step} part ${group + 1}`, project, branch: `g${group}/${index}` },
        machine: index === 2 && group % 3 === 0 ? CROWD_MACHINES[(group + 1) % 7]! : machine,
        ...{ parent: name, created: 29 + group * 9 - index, ago: 3 + group * 4 + index },
      })),
    ];
  }).flat(),
  ...Array.from({ length: 12 }, (_, index): DayChat => ({
    ...{ title: `Single chat ${index + 1}`, project: CROWD_PROJECTS[index % 3]! },
    ...{ branch: `s${index}`, machine: CROWD_MACHINES[index % 7]!, ago: 70 + index * 11 },
  })),
];
