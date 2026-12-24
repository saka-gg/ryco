import { useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { ArrowUpRightIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { buildTasksPageLocation } from "~/tasksRoute";
import { TaskContent } from "../../tasks/TasksPage";
import { TaskViewSwitcher } from "../../tasks/TasksPageLayout";
import type { TasksSearch } from "../../tasks/tasksSearch";
import type { TaskProjectScope } from "../../tasks/taskBoard.logic";
import { Button } from "../../ui/button";

export function ProjectTasks({ environmentId, projectId }: TaskProjectScope) {
  return (
    <ScopedTasks
      key={JSON.stringify([environmentId, projectId])}
      scope={{ environmentId, projectId }}
    />
  );
}

function ScopedTasks({ scope }: { scope: TaskProjectScope }) {
  const [search, setSearch] = useState<TasksSearch>({});
  const router = useRouter({ warn: false });
  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b px-4 py-2">
        <TaskViewSwitcher projectOnly view={search.view ?? "list"} onSearchChange={setSearch} />
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void router?.navigate(buildTasksPageLocation())}
        >
          All tasks <ArrowUpRightIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-5 pb-24">
        <div className={cn("mx-auto w-full", search.view !== "board" && "max-w-3xl")}>
          <TaskContent scope={scope} search={search} onSearchChange={setSearch} />
        </div>
      </div>
    </>
  );
}
