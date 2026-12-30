import { i18n } from "@ryco/client-runtime/i18n";
import { settingsUsageMessages } from "@ryco/client-runtime/i18n/messages/settingsUsage";
import {
  applyUsagePricePatch,
  resolveUsagePriceDrafts,
  savedRowId,
  USAGE_PRICE_FIELDS,
  USAGE_PRICE_LIMITS,
  usagePriceForm,
  type UsagePriceDraft,
  type UsagePriceForm,
  type UsagePricePatch,
  type UsagePriceWords,
} from "@ryco/client-runtime/state/settings/usagePrices";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import {
  machinePageValue,
  machineSettings,
  machineText,
  type MachineSettings,
} from "../machineSettings.ts";
import {
  buttonRow,
  leaveForm,
  menuRow,
  noteRow,
  openRow,
  plainRow,
  textRow,
  type PageReference,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";

/** A made-up name that shows what a model ID looks like. */
const EXAMPLE_MODEL = "claude-sonnet-5-5";

const usageText = () => i18n.translator(i18n.getSnapshot(), settingsUsageMessages);

function priceWords(): UsagePriceWords {
  const t = machineText();
  return {
    modelMissing: t("prices.problem.modelMissing"),
    modelTooLong: t("prices.problem.modelTooLong", { max: USAGE_PRICE_LIMITS.modelIdLength }),
    mapToMissing: t("prices.problem.mapToMissing"),
    pricesMissing: t("prices.problem.pricesMissing"),
    priceInvalid: t("prices.problem.priceInvalid"),
    tooMany: t("prices.problem.tooMany", { max: USAGE_PRICE_LIMITS.models }),
    issues: {
      duplicate: t("prices.problem.duplicate"),
      "self-map": t("prices.problem.selfMap"),
      loop: t("prices.problem.loop"),
      synthetic: t("prices.problem.synthetic"),
    },
  };
}

function summary({ mode, mapTo, prices }: UsagePriceForm): string {
  const t = machineText();
  return mode === "map"
    ? t("prices.summaryMap", { model: mapTo })
    : t("prices.summaryPrice", {
        input: prices.inputUsdPerMillion,
        output: prices.outputUsdPerMillion,
      });
}

/** The machine's own prices, and whether it counts with them at all. */
function readPrices(machine: MachineSettings) {
  const now = machine.read();
  const isSupported = now.config?.environment.capabilities.usagePriceOverrides === true;
  return {
    now,
    isSupported,
    saved: now.config?.settings.usagePriceOverrides ?? {},
    isEditable: now.editable && isSupported,
  };
}

/**
 * A machine's custom usage prices: a price per million tokens for a model its provider does not
 * price, or another model whose price counts. A shared setting: an edit here is this machine's
 * value.
 */
export function machineUsagePricesPage(core: SettingsCore, reference: PageReference): SettingsPage {
  const machine = machineSettings(core, reference);
  const target = (itemId?: string) =>
    ({
      kind: "sheet",
      page: "machine-usage-price",
      environmentId: machine.environmentId,
      projectId: null,
      ...(itemId === undefined ? {} : { itemId }),
    }) as const;
  return {
    read: () => {
      const t = machineText();
      const { now, isSupported, saved, isEditable } = readPrices(machine);
      const { rows } = resolveUsagePriceDrafts(saved, []);
      return machinePageValue(t("work.limits.usagePrices"), now, () => [
        ...(isSupported
          ? []
          : [{ id: "unsupported", rows: [noteRow("unsupported", t("prices.unsupported"))] }]),
        {
          id: "prices",
          footer: t("prices.footer"),
          rows: [
            ...(rows.length === 0
              ? [plainRow({ id: "none", label: usageText()("prices.emptyTitle") })]
              : rows.map(({ model, form }) =>
                  openRow({
                    id: `price.${model}`,
                    label: model,
                    detail: summary(form),
                    isEnabled: isEditable,
                    target: target(model),
                  }),
                )),
            openRow({
              id: "add",
              symbol: "plus",
              label: t("prices.add"),
              isEnabled: isEditable,
              target: target(),
            }),
          ],
        },
      ]);
    },
    subscribe: machine.subscribe,
  };
}

/**
 * A German keyboard's decimal key writes a comma. "3,125" may as well be three thousand, so what
 * reads as a number with thousands stays as typed and is refused.
 */
const withDecimalPoint = (text: string) =>
  /^\d+,\d+$/.test(text.trim()) && !/^[1-9]\d{0,2},\d{3}$/.test(text.trim())
    ? text.replace(",", ".")
    : text;

/** The price of the model `itemId`, or of a new one. What is entered stays here until Save. */
export function machineUsagePricePage(core: SettingsCore, reference: PageReference): SettingsPage {
  const machine = machineSettings(core, reference);
  const model = reference.itemId;
  const isNew = model === undefined;
  const draft = createCell<UsagePriceDraft>(
    isNew ? { id: "new", model: "", isNew } : { id: savedRowId(model), model, isNew },
  );
  const isSaving = createCell(false);
  const edit = (patch: Partial<UsagePriceDraft>) => draft.write({ ...draft.read(), ...patch });

  const write = async (patch: UsagePricePatch) => {
    if (isSaving.read()) return;
    isSaving.write(true);
    try {
      const { saved } = readPrices(machine);
      await machine.writeShared("usagePriceOverrides", applyUsagePricePatch(saved, patch));
    } finally {
      isSaving.write(false);
    }
    return "done" as const;
  };

  const save = () => {
    const { prices = {}, ...entered } = draft.read();
    const { errors, limitError, patch } = resolveUsagePriceDrafts(
      readPrices(machine).saved,
      [
        {
          ...entered,
          prices: Object.fromEntries(
            Object.entries(prices).map(([key, value]) => [key, withDecimalPoint(value)]),
          ),
        },
      ],
      priceWords(),
    );
    const problem = errors.get(entered.id) ?? limitError;
    if (problem !== null) throw new Error(problem);
    // An untouched new row is none to the shared rules; here it was asked to be saved.
    if (isNew && entered.model.trim() === "") throw new Error(priceWords().modelMissing);
    return write(patch);
  };

  return {
    read: () => {
      const t = machineText();
      const tUsage = usageText();
      const { now, saved, isEditable } = readPrices(machine);
      const title = model ?? t("prices.add");
      const current = draft.read();
      const row = resolveUsagePriceDrafts(saved, [current]).rows.find(
        ({ id }) => id === current.id,
      );
      if (row === undefined) {
        return { title, sections: [{ id: "gone", rows: [noteRow("gone", t("prices.gone"))] }] };
      }
      const { form } = row;
      const opened = usagePriceForm(isNew ? undefined : saved[model]);
      const isDirty =
        (isNew && row.model !== "") || JSON.stringify(form) !== JSON.stringify(opened);
      const field = (
        id: string,
        label: string,
        text: string,
        placeholder: string,
        submit: (text: string) => void,
        isNumber = false,
      ) =>
        textRow({
          id,
          label,
          text,
          placeholder,
          accessibilityLabel: label,
          isLive: true,
          isCode: !isNumber,
          keyboard: isNumber ? "decimal" : "text",
          submit,
        });
      return {
        title,
        action: {
          label: t("machine.save"),
          isEnabled: isEditable && isDirty,
          isBusy: isSaving.read(),
          act: save,
        },
        leaving: isDirty ? leaveForm(isNew) : null,
        sections: [
          ...(now.readOnlyReason === null
            ? []
            : [{ id: "why", rows: [noteRow("why", now.readOnlyReason, { tone: "plain" })] }]),
          {
            id: "model",
            rows: [
              ...(isNew
                ? [
                    field("model", t("prices.modelId"), row.model, EXAMPLE_MODEL, (text) =>
                      edit({ model: text }),
                    ),
                  ]
                : []),
              menuRow({
                id: "mode",
                label: t("prices.mode"),
                value: t(`prices.mode.${form.mode}`),
                choices: (["price", "map"] as const).map((mode) => ({
                  id: mode,
                  label: t(`prices.mode.${mode}`),
                  isSelected: mode === form.mode,
                })),
                choose: (mode) => edit({ mode: mode === "map" ? "map" : "price" }),
              }),
            ],
          },
          form.mode === "map"
            ? {
                id: "map",
                rows: [
                  field("map-to", t("prices.pricedLike"), form.mapTo, EXAMPLE_MODEL, (mapTo) =>
                    edit({ mapTo }),
                  ),
                ],
              }
            : {
                id: "price",
                footer: t("prices.unit"),
                rows: USAGE_PRICE_FIELDS.map(({ key, optional }) =>
                  field(
                    key,
                    optional
                      ? t("prices.optionalField", { field: tUsage(`prices.field.${key}`) })
                      : tUsage(`prices.field.${key}`),
                    form.prices[key],
                    optional ? t("prices.cachePlaceholder") : "0.00",
                    (text) => edit({ prices: { ...draft.read().prices, [key]: text } }),
                    true,
                  ),
                ),
              },
          ...(isNew
            ? []
            : [
                {
                  id: "remove",
                  rows: [
                    buttonRow({
                      id: "remove",
                      label: t("machine.remove"),
                      isDestructive: true,
                      isEnabled: isEditable && !isSaving.read(),
                      confirm: {
                        title: t("prices.removeTitle", { model }),
                        message: t("prices.removeMessage"),
                        confirmLabel: t("machine.remove"),
                      },
                      act: () => write({ [model]: null }),
                    }),
                  ],
                },
              ]),
        ],
      };
    },
    subscribe: (changed) =>
      subscribeAll([machine.subscribe, draft.subscribe, isSaving.subscribe], changed),
  };
}
