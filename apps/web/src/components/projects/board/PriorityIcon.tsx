import {
  ChevronDownIcon,
  ChevronUpIcon,
  ChevronsDownIcon,
  ChevronsUpIcon,
  EqualIcon,
  FlagIcon,
} from "lucide-react";

/** Recognize common priorities without discarding custom project values. */
export function PriorityIcon({ priority }: { priority: string }) {
  const name = priority.trim().toLowerCase();
  const [Icon, tint] = /\b(highest|urgent|blocker|critical|p0)\b/u.test(name)
    ? [ChevronsUpIcon, "text-rose-500"]
    : /\b(high|major|p1)\b/u.test(name)
      ? [ChevronUpIcon, "text-orange-500"]
      : /\b(medium|normal|p2)\b/u.test(name)
        ? [EqualIcon, "text-amber-500"]
        : /\b(low|minor|p3)\b/u.test(name)
          ? [ChevronDownIcon, "text-blue-500"]
          : /\b(lowest|trivial|p4)\b/u.test(name)
            ? [ChevronsDownIcon, "text-slate-500"]
            : [FlagIcon, "text-muted-foreground"];
  return <Icon className={"size-3.5 shrink-0 " + tint} strokeWidth={2.75} aria-hidden />;
}
