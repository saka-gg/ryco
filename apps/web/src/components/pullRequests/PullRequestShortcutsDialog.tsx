import { pullRequestsMessages } from "@ryco/client-runtime/i18n/messages/pullRequests";
import type { ScriptShortcutScope } from "@ryco/client-runtime/state/settings";
import { useTranslation } from "~/i18n";

import { useAppKeybindings } from "../../appKeybindings";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { KeyHint } from "./primitives";

type ShortcutRowId =
  | "nextInList"
  | "nextPullRequest"
  | "stackLayer"
  | "tabs"
  | "nextThread"
  | "search"
  | "toggleList"
  | "review"
  | "markViewed"
  | "fileTree"
  | "diffStyle"
  | "commitScope"
  | "submit"
  | "nextAction"
  | "stack"
  | "askAgent"
  | "editTitle"
  | "openOnHost"
  | "thisList";

/** Keys, then the row's label (`shortcuts.row.<id>`). */
type ShortcutRow = readonly [keys: ReadonlyArray<string>, id: ShortcutRowId];

const SHORTCUT_GROUPS: ReadonlyArray<{
  /** `shortcuts.group.<id>`. */
  readonly id: "move" | "review" | "act";
  readonly rows: ReadonlyArray<ShortcutRow>;
  /** Also lists the find key (the user's thread-find binding) here. */
  readonly findRow?: true;
}> = [
  {
    id: "move",
    rows: [
      [["J", "K"], "nextInList"],
      [["⇧J", "⇧K"], "nextPullRequest"],
      [["[", "]"], "stackLayer"],
      [["1", "2", "3", "4"], "tabs"],
      [["N", "P"], "nextThread"],
      [["/"], "search"],
      [["\\"], "toggleList"],
    ],
  },
  {
    id: "review",
    rows: [
      [["R"], "review"],
      [["V"], "markViewed"],
      [["F"], "fileTree"],
      [["U"], "diffStyle"],
      [["C"], "commitScope"],
      [["⌘", "↵"], "submit"],
    ],
    findRow: true,
  },
  {
    id: "act",
    rows: [
      [["M"], "nextAction"],
      [["S"], "stack"],
      [["A"], "askAgent"],
      [["E"], "editTitle"],
      [["O"], "openOnHost"],
      [["?"], "thisList"],
    ],
  },
];

export function PullRequestShortcutsDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The repository's project: a project shortcut on the same key takes it there. */
  readonly scope?: ScriptShortcutScope | null | undefined;
}) {
  const t = useTranslation(pullRequestsMessages);
  const keybindings = useAppKeybindings(props.scope ?? null);
  // Find in the diff follows the thread-find binding, so the row shows that key;
  // none when nothing is bound to it (or the key runs a project shortcut here).
  const findKey = shortcutLabelForCommand(keybindings, "thread.find");
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("shortcuts.title")}</DialogTitle>
          <DialogDescription>{t("shortcuts.description")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="grid gap-6 pb-6">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.id} className="grid gap-2">
              <h3 className="text-[11px] text-muted-foreground">
                {t(`shortcuts.group.${group.id}`)}
              </h3>
              <dl className="grid gap-1.5">
                {group.rows.map(([keys, id]) => (
                  <ShortcutRowView key={id} keys={keys} label={t(`shortcuts.row.${id}`)} />
                ))}
                {group.findRow && findKey !== null ? (
                  <ShortcutRowView keys={[findKey]} label={t("shortcuts.row.find")} />
                ) : null}
              </dl>
            </section>
          ))}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function ShortcutRowView(props: { readonly keys: ReadonlyArray<string>; readonly label: string }) {
  return (
    <div className="flex items-center justify-between gap-4 text-[13px]">
      <dt className="text-foreground/90">{props.label}</dt>
      <dd className="flex shrink-0 items-center gap-1">
        {props.keys.map((key) => (
          <KeyHint key={key}>{key}</KeyHint>
        ))}
      </dd>
    </div>
  );
}
