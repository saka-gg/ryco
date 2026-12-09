import { cn } from "../lib/utils";

/**
 * A thread's tags as quiet chips in a list row: the first `max`, then "+N" for the rest. The
 * full list is in the row's label for assistive tech and in its tooltip.
 */
export function ThreadTagChips(props: {
  readonly tags: ReadonlyArray<string> | undefined;
  readonly max?: number;
  readonly className?: string;
}) {
  const tags = props.tags ?? [];
  if (tags.length === 0) return null;
  const max = props.max ?? 2;
  const shown = tags.slice(0, max);
  const hidden = tags.length - shown.length;
  return (
    <span
      className={cn("flex min-w-0 shrink items-center gap-0.5 overflow-hidden", props.className)}
      aria-label={`Tags: ${tags.join(", ")}`}
      title={tags.join(", ")}
      data-testid="thread-tag-chips"
    >
      {shown.map((tag) => (
        <span
          key={tag}
          aria-hidden
          className="min-w-0 max-w-20 truncate rounded-sm bg-foreground/6 px-1 text-[10px] leading-4 font-medium text-muted-foreground/80"
        >
          {tag}
        </span>
      ))}
      {hidden > 0 ? (
        <span aria-hidden className="shrink-0 text-[10px] leading-4 text-muted-foreground/60">
          +{hidden}
        </span>
      ) : null}
    </span>
  );
}
