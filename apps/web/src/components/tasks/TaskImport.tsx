import { Button } from "../ui/button";
import type { Board } from "../projects/board/kanbanModel";

/** Migration is explicit: device-only cards can contain private text. Keep the
 * source intact even after a successful import. */
export function TaskImport({
  boards,
  imported,
  onCopy,
  saving,
}: {
  boards: readonly Board[];
  imported: ReadonlySet<string>;
  onCopy: (board: Board) => void;
  saving: boolean;
}) {
  return (
    <section className="mx-auto w-full max-w-xl space-y-4 overflow-auto p-5 text-sm">
      <h2 className="text-lg font-semibold">Import a device board</h2>
      <p className="text-muted-foreground">
        Create tasks on this project’s node, including notes, tags and links. Other owner
        connections to the node will see them. The original board stays on this device.
      </p>
      {boards.map((board) => (
        <div key={board.id} className="flex items-center justify-between gap-3 border-b pb-3">
          <div className="min-w-0">
            <p className="truncate font-medium">{board.title}</p>
            <span className="text-xs text-muted-foreground">
              {board.columns.reduce((n, c) => n + c.cards.length, 0)} cards
            </span>
          </div>
          <Button
            size="sm"
            disabled={saving || imported.has(board.id)}
            onClick={() =>
              onCopy({
                ...board,
                columns: board.columns.map((c) => ({
                  ...c,
                  done: /^(done|closed|completed|resolved)$/iu.test(c.title),
                })),
              })
            }
          >
            {imported.has(board.id) ? "Imported" : "Import board"}
          </Button>
        </div>
      ))}
    </section>
  );
}
