import { expect, vi } from "vite-plus/test";

/** What just came into view is not answered by a click that was already on its way. */
export const askSettles = () => new Promise((resolve) => setTimeout(resolve, 400));

/** One chip of the line, by what it stands for. */
export const deckChip = (kind: string) =>
  document.querySelector<HTMLButtonElement>(`[data-composer-deck] .deck-chip[data-kind="${kind}"]`);

/** Opens what a chip of the line stands for, as a click on it does. */
export async function openDeckPanel(kind: string): Promise<HTMLElement> {
  await vi.waitFor(() => expect(deckChip(kind)).not.toBeNull(), { timeout: 8_000, interval: 16 });
  if (deckChip(kind)!.getAttribute("aria-expanded") !== "true") deckChip(kind)!.click();
  return vi.waitFor(() => {
    const panel = document.querySelector<HTMLElement>(
      `[data-testid="composer-deck-panel-${kind}"]`,
    );
    expect(panel).not.toBeNull();
    return panel!;
  });
}
