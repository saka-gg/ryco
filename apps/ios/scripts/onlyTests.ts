/**
 * What `--only` names, as arguments for `xcodebuild test`: the flag may be given several times,
 * each with one test or several separated by commas. Everything runs without it.
 */
export function onlyTestingArguments(only: ReadonlyArray<string> = []): ReadonlyArray<string> {
  const named = only.flatMap((value) => value.split(",").map((test) => test.trim()));
  // xcodebuild would take an empty name for no choice at all and run everything.
  if (named.includes("")) throw new Error("--only names no test.");
  return [...new Set(named)].map((test) => `-only-testing:${test}`);
}
