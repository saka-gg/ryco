import { describe, expect, it } from "vite-plus/test";

import { ruleTester } from "../ruleTester.ts";
import rule, { isTranslatableText } from "./no-untranslated-text.ts";

const MESSAGE =
  "Untranslated text: add it to the namespace's English catalog and read it with t(...) (docs/i18n.md).";
const FILE = "/repo/apps/web/src/components/settings/Thing.tsx";
const tsx = { lang: "tsx" } as const;

describe("isTranslatableText", () => {
  it("passes text without letters and language-neutral words", () => {
    for (const text of ["", "  ", "·", "→", "42", "—", " Ryco ", "Esc", "Aa", "{ }"]) {
      expect(isTranslatableText(text), text).toBe(false);
    }
  });

  it("flags prose in any script", () => {
    for (const text of ["Settings", " Close settings ", "Größe", "設定", "a"]) {
      expect(isTranslatableText(text), text).toBe(true);
    }
  });
});

ruleTester.run("ryco/no-untranslated-text", rule, {
  valid: [
    {
      name: "allows text read from a catalog",
      filename: FILE,
      languageOptions: { parserOptions: tsx },
      code: `<button aria-label={t("page.close")} title={t("page.close")}>{t("page.title")}</button>`,
    },
    {
      name: "allows punctuation, numbers and language-neutral words",
      filename: FILE,
      languageOptions: { parserOptions: tsx },
      code: `<span>{count} · {total} <kbd>Esc</kbd> Ryco 42%</span>`,
    },
    {
      name: "ignores props that are not copy",
      filename: FILE,
      languageOptions: { parserOptions: tsx },
      code: `<div className="flex items-center" data-testid="settings page" role="group" id="settings-language" />`,
    },
    {
      name: "ignores keys that hold catalog keys, not text",
      filename: FILE,
      code: `const DESTINATIONS = { tasks: { labelKey: "destination.tasks" } };`,
    },
    {
      name: "ignores a computed key and a method",
      filename: FILE,
      code: `const o = { [title]: "Settings", label() { return "x"; } };`,
    },
    {
      name: "ignores test files",
      filename: "/repo/apps/web/src/components/settings/Thing.test.tsx",
      languageOptions: { parserOptions: tsx },
      code: `<button title="Close">Close</button>`,
    },
  ],
  invalid: [
    {
      name: "reports JSX text",
      filename: FILE,
      languageOptions: { parserOptions: tsx },
      code: `<h1>\n  Settings\n</h1>`,
      errors: [{ message: MESSAGE, line: 1 }],
    },
    {
      name: "reports a string or template child, through ?: and &&",
      filename: FILE,
      languageOptions: { parserOptions: tsx },
      code: `<p>{"Loading"}{\`\${n} settings\`}{open ? "Hide" : t("show")}{busy && "Saving"}</p>`,
      errors: [
        { message: MESSAGE },
        { message: MESSAGE },
        { message: MESSAGE },
        { message: MESSAGE },
      ],
    },
    {
      name: "reports copy props, including names ending in Label or Description",
      filename: FILE,
      languageOptions: { parserOptions: tsx },
      code: `<Row aria-label="Close" placeholder={"Search"} triggerLabel="Pick" emptyDescription={x ?? "None yet"} />`,
      errors: [
        { message: MESSAGE },
        { message: MESSAGE },
        { message: MESSAGE },
        { message: MESSAGE },
      ],
    },
    {
      name: "reports copy keys in objects, such as toast titles and option labels",
      filename: FILE,
      code: `toast({ title: "Copied", description: \`\${name} is ready\` }); const o = [{ value: "a", label: "Off" }];`,
      errors: [{ message: MESSAGE }, { message: MESSAGE }, { message: MESSAGE }],
    },
  ],
});
