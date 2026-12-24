import { LayersIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import { ProjectFavicon } from "./ProjectFavicon";
import { SearchPicker } from "./ui/search-picker";

type Checkout = Pick<
  ProjectCheckoutOption,
  | "key"
  | "environmentId"
  | "projectId"
  | "name"
  | "cwd"
  | "environmentLabel"
  | "customAvatarContentHash"
>;

function Artwork({ option, className }: { option: Checkout; className: string }) {
  return (
    <ProjectFavicon
      environmentId={option.environmentId}
      cwd={option.cwd}
      projectId={option.projectId}
      customAvatarContentHash={option.customAvatarContentHash}
      fallbackName={option.name}
      className={cn("shrink-0", className)}
    />
  );
}

const ALL_REPOSITORIES_KEY = "all-repositories";

type AllRepositories = {
  label: string;
  hint: string;
  selected: boolean;
  onSelect: () => void;
};

/** Keep checkout identity independent of its display name, including same-name folders on one node. */
export function ProjectCheckoutPicker<T extends Checkout>({
  options,
  current,
  onSelect,
  all,
  label = "Project",
  placeholder = "Search projects",
  empty = "No matching projects",
  fallback = "Choose a project",
  className,
}: {
  options: readonly T[];
  current: T | null;
  onSelect: (option: T) => void;
  all?: AllRepositories;
  label?: string;
  placeholder?: string;
  empty?: string;
  fallback?: string;
  className?: string;
}) {
  const items = all ? [{ key: ALL_REPOSITORIES_KEY, all }, ...options] : options;
  return (
    <SearchPicker
      items={items}
      disabled={!items.length}
      value={all?.selected ? ALL_REPOSITORIES_KEY : (current?.key ?? null)}
      label={label}
      placeholder={placeholder}
      empty={empty}
      searchText={(item) =>
        "all" in item ? item.all.label : [item.name, item.environmentLabel, item.cwd].join(" ")
      }
      onSelect={(item) => ("all" in item ? item.all.onSelect() : onSelect(item))}
      className={cn("h-8 max-w-[26rem] px-2 text-sm", className)}
      renderItem={(item) => (
        <span className="flex min-w-0 items-center gap-2.5 py-1">
          {"all" in item ? (
            <LayersIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
          ) : (
            <Artwork option={item} className="size-5" />
          )}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-2 text-sm">
              <span className="truncate font-medium">
                {"all" in item ? item.all.label : item.name}
              </span>
              {!("all" in item) && item.environmentLabel ? (
                <span className="ml-auto max-w-[45%] truncate rounded bg-muted px-1.5 text-[11px] text-muted-foreground">
                  {item.environmentLabel}
                </span>
              ) : null}
            </span>
            <span
              className="truncate text-[11px] text-muted-foreground"
              title={"all" in item ? undefined : item.cwd}
            >
              {"all" in item ? item.all.hint : item.cwd}
            </span>
          </span>
        </span>
      )}
    >
      {all?.selected ? (
        <LayersIcon aria-hidden className="size-3.5 shrink-0 opacity-80" />
      ) : current ? (
        <Artwork option={current} className={all ? "size-3.5" : "size-4"} />
      ) : null}
      <span className="truncate" title={all?.selected ? all.hint : current?.cwd}>
        {all?.selected ? all.label : (current?.name ?? fallback)}
      </span>
      {!all && current?.environmentLabel ? (
        <span className="max-w-[45%] truncate text-xs text-muted-foreground">
          {current.environmentLabel}
        </span>
      ) : null}
    </SearchPicker>
  );
}
