import { i18n } from "@ryco/client-runtime/i18n";
import { mobileMachineMessages } from "@ryco/client-runtime/i18n/messages/mobileMachine";

import type { TopicValue } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { settingsContract } from "./contract.ts";

type PageTopic = (typeof settingsContract)["topics"]["page"];
export type PageReference = PageTopic["params"]["Type"];
export type WirePage = TopicValue<PageTopic>;
type WireRow = WirePage["lists"]["sections"][number]["rows"][number];
type Control = WireRow["control"];
export type RowTarget = Extract<Control, { readonly kind: "open" }>["target"];
export type RowConfirm = NonNullable<WireRow["confirm"]>;
export type RowChange =
  (typeof settingsContract)["commands"]["change"]["payload"]["Type"]["change"];

/** What a change may answer with: the page did its job and closes. */
export type RowAnswer = void | "done";
type Act<Arguments extends ReadonlyArray<unknown>> = (
  ...values: Arguments
) => RowAnswer | Promise<RowAnswer>;

/** A row with what each change does. Only the row crosses the bridge. */
export interface PageRow {
  readonly wire: WireRow;
  readonly run: (change: RowChange) => (() => RowAnswer | Promise<RowAnswer>) | null;
}

export interface PageSection {
  readonly id: string;
  readonly title?: string | null | undefined;
  readonly footer?: string | null | undefined;
  readonly rows: ReadonlyArray<PageRow>;
}

export interface PageValue {
  readonly title: string;
  /** Shown instead of the rows. */
  readonly loading?: string | null;
  readonly intro?: string | null;
  readonly footer?: string | null;
  readonly searchPlaceholder?: string;
  /** Saves the form the page is. */
  readonly action?: {
    readonly label: string;
    readonly isEnabled: boolean;
    readonly isBusy: boolean;
    readonly act: Act<[]>;
  };
  /** Asked before the page closes with something in it that is not saved. */
  readonly leaving?: WirePage["state"]["leaving"];
  readonly sections: ReadonlyArray<PageSection>;
}

/** One open page. What it remembers ends with it. */
export interface SettingsPage {
  readonly read: () => PageValue;
  /** What it listens to, and does while it is open. */
  readonly subscribe: (changed: () => void) => () => void;
  readonly search?: (text: string) => void;
  /** What pulling the page down does; pages without it cannot be pulled. */
  readonly refresh?: () => Promise<void>;
}

export type SettingsCore = Pick<
  PhoneCore,
  "platform" | "preferences" | "savedContent" | "settings"
>;

interface RowBase {
  readonly id: string;
  readonly label: string;
  readonly detail?: string | null | undefined;
  readonly value?: string | null | undefined;
  readonly symbol?: string | undefined;
  readonly isEnabled?: boolean;
  readonly isDestructive?: boolean;
  readonly confirm?: RowConfirm | null;
}

function row(base: RowBase, control: Control, run: PageRow["run"] = () => null): PageRow {
  const isEnabled = base.isEnabled ?? true;
  return {
    wire: {
      id: base.id,
      label: base.label,
      detail: base.detail ?? null,
      value: base.value ?? null,
      symbol: base.symbol ?? null,
      isEnabled,
      isDestructive: base.isDestructive ?? false,
      confirm: base.confirm ?? null,
      control,
    },
    run: (change) => (isEnabled ? run(change) : null),
  };
}

export const plainRow = (base: RowBase) => row(base, { kind: "none" });

export const noteRow = (
  id: string,
  text: string,
  {
    tone = "muted",
    isBusy = false,
  }: { tone?: "muted" | "plain" | "danger"; isBusy?: boolean } = {},
) => row({ id, label: text }, { kind: "note", tone, isBusy });

export const openRow = (base: RowBase & { readonly target: RowTarget }) =>
  row(base, { kind: "open", target: base.target });

export const switchRow = (
  base: RowBase & { readonly isOn: boolean; readonly set: Act<[boolean]> },
) =>
  row(base, { kind: "switch", isOn: base.isOn }, (change) =>
    change.kind === "switch" ? () => base.set(change.isOn) : null,
  );

const onTap =
  (act: Act<[]>): PageRow["run"] =>
  (change) =>
    change.kind === "tap" ? act : null;

export const buttonRow = (base: RowBase & { readonly act: Act<[]> }) =>
  row(base, { kind: "button" }, onTap(base.act));

export const choiceRow = (
  base: RowBase & { readonly isSelected: boolean; readonly act: Act<[]> },
) => row(base, { kind: "choice", isSelected: base.isSelected }, onTap(base.act));

export const stepRow = (
  base: RowBase & {
    readonly canDecrease: boolean;
    readonly canIncrease: boolean;
    readonly decreaseLabel: string;
    readonly increaseLabel: string;
    readonly step: Act<[-1 | 1]>;
  },
) => {
  const { canDecrease, canIncrease, decreaseLabel, increaseLabel } = base;
  return row(
    base,
    { kind: "step", canDecrease, canIncrease, decreaseLabel, increaseLabel },
    (change) =>
      change.kind === "step" ? () => base.step(change.direction === "decrease" ? -1 : 1) : null,
  );
};

interface RowChoice {
  readonly id: string;
  readonly label: string;
  readonly isSelected: boolean;
}

const onChoose =
  (choices: ReadonlyArray<RowChoice>, choose: Act<[string]>): PageRow["run"] =>
  (change) =>
    change.kind === "choose" && choices.some((choice) => choice.id === change.choice)
      ? () => choose(change.choice)
      : null;

interface ChoicesBase extends RowBase {
  readonly choices: ReadonlyArray<RowChoice>;
  readonly choose: Act<[string]>;
}

const wireChoices = (choices: ReadonlyArray<RowChoice>) =>
  choices.map(({ id, label, isSelected }) => ({ id, label, isSelected }));

export const menuRow = (base: ChoicesBase & { readonly message?: string }) =>
  row(
    base,
    { kind: "menu", message: base.message ?? null, choices: wireChoices(base.choices) },
    onChoose(base.choices, base.choose),
  );

export const chipsRow = (base: ChoicesBase) =>
  row(
    base,
    { kind: "chips", choices: wireChoices(base.choices) },
    onChoose(base.choices, base.choose),
  );

type TextControl = Extract<Control, { readonly kind: "text" }>;

export const textRow = (
  base: RowBase & {
    readonly text: string;
    readonly placeholder: string;
    readonly accessibilityLabel: string;
    readonly submit: Act<[string]>;
  } & Partial<Pick<TextControl, "isLive" | "isMultiline" | "isCode" | "keyboard">>,
) => {
  const { text, placeholder, accessibilityLabel } = base;
  return row(
    base,
    {
      kind: "text",
      text,
      placeholder,
      accessibilityLabel,
      isLive: base.isLive ?? false,
      isMultiline: base.isMultiline ?? false,
      isCode: base.isCode ?? false,
      keyboard: base.keyboard ?? "text",
    },
    (change) => (change.kind === "text" ? () => base.submit(change.text) : null),
  );
};

type PromptControl = Extract<Control, { readonly kind: "prompt" }>;
type PromptField = PromptControl["fields"][number];

export const promptField = (
  field: Pick<PromptField, "id" | "label"> & Partial<PromptField>,
): PromptField => ({
  placeholder: "",
  text: "",
  isSecret: false,
  isMultiline: false,
  isNumeric: false,
  ...field,
});

/** Asks in a sheet. `submit` gets one text per field; what it throws shows there. */
export const promptRow = (
  base: RowBase & {
    readonly title: string;
    readonly message?: string | null | undefined;
    readonly fields: ReadonlyArray<PromptField>;
    readonly toggle?: PromptControl["toggle"];
    readonly confirmLabel: string;
    readonly asksFirst?: boolean;
    readonly submit: Act<[texts: ReadonlyArray<string>, isOn: boolean]>;
    readonly remove?: {
      readonly label: string;
      readonly isDestructive?: boolean;
      readonly act: Act<[]>;
    } | null;
  },
) => {
  const { title, fields, confirmLabel, submit, remove } = base;
  return row(
    base,
    {
      kind: "prompt",
      title,
      message: base.message ?? null,
      fields,
      toggle: base.toggle ?? null,
      confirmLabel,
      removeLabel: remove?.label ?? null,
      removeIsDestructive: remove?.isDestructive ?? true,
      asksFirst: base.asksFirst ?? false,
    },
    (change) => {
      if (change.kind === "tap") return remove?.act ?? null;
      return change.kind === "prompt" && change.texts.length === fields.length
        ? () => submit(change.texts, change.isOn)
        : null;
    },
  );
};

export const copyRow = (base: RowBase & { readonly text: string }) =>
  row(base, { kind: "copy", text: base.text });

export const appIconsRow = (
  id: string,
  label: string,
  icons: Omit<Extract<Control, { readonly kind: "app-icons" }>, "kind">,
) => row({ id, label }, { kind: "app-icons", ...icons });

/** The row id under which `PageValue.action` is called. */
const ACTION = "action";

/** What `change` does to a row as the page stands now; null when the row does not offer it. */
export function findChange(
  page: PageValue,
  rowId: string,
  change: RowChange,
): (() => RowAnswer | Promise<RowAnswer>) | null {
  if (rowId === ACTION) {
    const { action } = page;
    return action?.isEnabled && !action.isBusy && change.kind === "tap" ? action.act : null;
  }
  return (
    page.sections
      .flatMap(({ rows }) => rows)
      .find(({ wire }) => wire.id === rowId)
      ?.run(change) ?? null
  );
}

/** The question of a form that is left with something in it. */
export function leaveForm(isNew: boolean): NonNullable<PageValue["leaving"]> {
  const t = i18n.translator(i18n.getSnapshot(), mobileMachineMessages);
  return {
    title: isNew ? t("form.leave.newTitle") : t("form.leave.title"),
    message: t("form.leave.message"),
    leaveLabel: t("form.leave.discard"),
    stayLabel: t("form.leave.keep"),
  };
}

/** Words around the rows, the same on every page. */
type PageWords = Pick<WirePage["state"], "cancelLabel" | "changeFailed">;

export const wirePage = (page: PageValue, words: PageWords, canRefresh: boolean): WirePage => ({
  state: {
    ...words,
    canRefresh,
    loading: page.loading ?? null,
    title: page.title,
    intro: page.intro ?? null,
    footer: page.footer ?? null,
    searchPlaceholder: page.searchPlaceholder ?? null,
    action:
      page.action === undefined
        ? null
        : {
            label: page.action.label,
            isEnabled: page.action.isEnabled,
            isBusy: page.action.isBusy,
          },
    leaving: page.leaving ?? null,
  },
  lists: {
    sections: page.loading
      ? []
      : page.sections.map(({ id, title, footer, rows }) => ({
          id,
          title: title ?? null,
          footer: footer ?? null,
          rows: rows.map(({ wire }) => wire),
        })),
  },
});
