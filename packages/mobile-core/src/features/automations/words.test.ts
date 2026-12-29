process.env.TZ = "Europe/Berlin";

import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import {
  blankScheduleDraft,
  validateScheduleDraft,
  type ScheduleDraft,
} from "@ryco/client-runtime/state/agentControl";
import { ProviderInstanceId } from "@ryco/contracts";
import { ProjectId } from "@ryco/contracts/base-schemas";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { draftProblems } from "./problems.ts";
import {
  draftCadence,
  intervalWords,
  nextWords,
  oneFullStop,
  placeWords,
  readAutomationWords,
} from "./words.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Wednesday 14 January 2026, 11:00 in Berlin. */
const NOW = Date.UTC(2026, 0, 14, 10);
const WEEKDAYS = [1, 2, 3, 4, 5];

const draft = (fields: Partial<ScheduleDraft> = {}): ScheduleDraft => ({
  ...blankScheduleDraft({
    projectId: ProjectId.make("ryco"),
    nowMs: NOW,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  }),
  title: "Morning review",
  prompt: "Review it.",
  ...fields,
});
const onDays = (weekdays: ReadonlyArray<number>, fields: Partial<ScheduleDraft> = {}) =>
  draft({ kind: "calendar", weekdays, ...fields });

const show = (language: string) => i18n.select(resolveLocaleSelection(language, []));
const cadence = (of: ScheduleDraft, saysZone = false) =>
  draftCadence(of, NOW, readAutomationWords(), { saysZone });
const problems = (of: ScheduleDraft, attempted = true) =>
  draftProblems(
    of,
    validateScheduleDraft(of, { nowMs: NOW }).errors,
    { nowMs: NOW, attempted, titleTouched: false, modelLabel: "GPT-5" },
    readAutomationWords(),
  );

afterAll(() => show("en"));

describe.each([
  {
    language: "en",
    daily: "Every day at 09:00",
    weekdays: "Every weekday at 09:00",
    weekend: "Every weekend day at 09:00",
    two: /^Every Mon.* Thu.* at 09:00$/,
    berlin: "Every day at 09:00, Berlin time",
    tokyo: "Every day at 09:00, Tokyo time",
    ninety: "Every 1 h 30 min",
    twoDays: "Every 2 days at 09:00",
    once: "Once, tomorrow 09:00",
    webhook: "When its webhook is called",
    next: "Next: tomorrow 01:00 your time",
    soon: "Next: today 13:00, in 2h",
    span: ["45 min", "1 h 30 min", "36 hours", "1 day", "90 days"],
    missing: ["Give it a short name.", "Say what the agent should do on each run."],
    noRun: "No run falls between the first run and the end. Pick another day or a later end.",
    past: "Use",
    places: ["New worktree", "Main checkout", "New chat", "Existing chat"],
  },
  {
    language: "de",
    daily: "Jeden Tag um 09:00",
    weekdays: "Jeden Werktag um 09:00",
    weekend: "Jeden Wochenendtag um 09:00",
    two: /^Jeden Mo.* Do.* um 09:00$/,
    berlin: "Jeden Tag um 09:00, Zeitzone Berlin",
    tokyo: "Jeden Tag um 09:00, Zeitzone Tokyo",
    ninety: "Alle 1 Std. 30 Min.",
    twoDays: "Alle 2 Tage um 09:00",
    once: "Einmal, morgen 09:00",
    webhook: "Wenn der Webhook aufgerufen wird",
    next: "Nächster Lauf: morgen 01:00 deiner Zeit",
    soon: "Nächster Lauf: heute 13:00, in 2 Std.",
    span: ["45 Min.", "1 Std. 30 Min.", "36 Stunden", "1 Tag", "90 Tage"],
    missing: ["Gib ihr einen kurzen Namen.", "Schreib, was der Agent bei jedem Lauf tun soll."],
    noRun:
      "Zwischen dem ersten Lauf und dem Ende liegt kein Termin. Wähle einen anderen Tag oder ein späteres Ende.",
    past: "verwenden",
    places: ["Neuer Worktree", "Haupt-Checkout", "Neuer Chat", "Bestehender Chat"],
  },
])("a schedule in words ($language)", (said) => {
  beforeAll(() => show(said.language));

  it("names the days and the time", () => {
    expect(cadence(onDays([0, 1, 2, 3, 4, 5, 6]))).toBe(said.daily);
    expect(cadence(onDays(WEEKDAYS))).toBe(said.weekdays);
    expect(cadence(onDays([0, 6]))).toBe(said.weekend);
    expect(cadence(onDays([1, 4]))).toMatch(said.two);
  });

  it("says the zone where asked, and always one that is not the phone's", () => {
    const all = [0, 1, 2, 3, 4, 5, 6];
    expect(cadence(onDays(all), true)).toBe(said.berlin);
    // 09:00 in Tokyo is 01:00 in Berlin.
    const start = Date.UTC(2026, 0, 15, 0);
    expect(cadence(onDays(all, { timeZone: "Asia/Tokyo", start }))).toBe(said.tokyo);
    expect(nextWords(start, NOW, readAutomationWords(), true)).toBe(said.next);
    expect(nextWords(NOW + 2 * HOUR, NOW, readAutomationWords(), false)).toBe(said.soon);
  });

  it("does not round an interval", () => {
    expect(cadence(draft({ intervalMs: 90 * MINUTE }))).toBe(said.ninety);
    expect(cadence(draft({ intervalMs: 2 * DAY }))).toBe(said.twoDays);
    expect(
      [45 * MINUTE, 90 * MINUTE, 36 * HOUR, DAY, 90 * DAY].map((ms) =>
        intervalWords(ms, readAutomationWords()),
      ),
    ).toEqual(said.span);
  });

  it("has words for one run and for a webhook", () => {
    expect(cadence(draft({ kind: "once" }))).toBe(said.once);
    expect(cadence(draft({ kind: "webhook" }))).toBe(said.webhook);
  });

  it("names where a run goes, by itself", () => {
    expect(
      (["worktree", "local", "newChat", "chat"] as const).map((place) =>
        placeWords(place, readAutomationWords()),
      ),
    ).toEqual(said.places);
  });

  it("asks for what is missing only once Save was tapped", () => {
    const empty = draft({ title: "", prompt: " " });
    expect(problems(empty, false)).toEqual([]);
    expect(problems(empty).map((problem) => problem.text)).toEqual(said.missing);
  });

  it("says that no chosen day comes before the end, without a wrong remedy", () => {
    const start = Date.UTC(2026, 0, 15, 8);
    const never = onDays([1], { start, endsAt: start + DAY });
    expect(problems(never)).toEqual([{ field: "interval", text: said.noRun, fix: null }]);
  });

  it("offers the next time for one that has passed", () => {
    const [problem, ...others] = problems(onDays(WEEKDAYS, { start: NOW - DAY }));
    expect(others).toEqual([]);
    expect(problem?.field).toBe("start");
    expect(problem?.fix?.label).toContain(said.past);
    expect(problem?.fix?.value).toBeGreaterThan(NOW);
  });
});

it("ends a sentence once, also after a shortened month", () => {
  expect(oneFullStop("Keine Läufe mehr. Endete am 28. Dez..")).toBe(
    "Keine Läufe mehr. Endete am 28. Dez.",
  );
  expect(oneFullStop("Wird geladen...")).toBe("Wird geladen...");
  expect(oneFullStop("No runs left. It ended Dec 28.")).toBe("No runs left. It ended Dec 28.");
});

describe("daylight saving", () => {
  it("keeps the time of day when the clocks change", async () => {
    await show("en");
    // Sunday 29 March 2026 has no 02:30 in Berlin; Monday's 09:00 is 07:00 UTC, not 08:00.
    const before = onDays(WEEKDAYS, { start: Date.UTC(2026, 2, 27, 8) });
    const after = onDays(WEEKDAYS, { start: Date.UTC(2026, 2, 30, 7) });
    expect(cadence(before)).toBe("Every weekday at 09:00");
    expect(cadence(after)).toBe("Every weekday at 09:00");
  });
});
