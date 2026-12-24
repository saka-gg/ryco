import { composerChip } from "@ryco/mobile-core/features/composer/model/composerChips";
import type { ComposerInlineToken } from "@ryco/shared/composerInlineTokens";

export interface ComposerEditorTokenChip {
  readonly type: ComposerInlineToken["type"];
  readonly source: string;
  readonly start: number;
  readonly end: number;
  readonly label: string;
  /** A file mention's type icon; skills and thread mentions draw none. */
  readonly iconUri: string | null;
}

/** What the native editor draws for each inline token, a file with its file-type icon. */
export function composerEditorTokenChips(input: {
  readonly tokens: ReadonlyArray<ComposerInlineToken>;
  readonly skillLabels: ReadonlyMap<string, string>;
  readonly threadTitles: ReadonlyMap<string, string> | undefined;
  readonly fileIconUri: (path: string) => string;
}): ComposerEditorTokenChip[] {
  return input.tokens.map((token) => {
    const { kind, start, end, label } = composerChip(token, input);
    const iconUri = kind === "file" ? input.fileIconUri(token.value) : null;
    return { type: token.type, source: token.source, start, end, label, iconUri };
  });
}
