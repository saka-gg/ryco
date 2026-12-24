/** Keep palette choices stable in saved boards and legible in both themes. */
export const colors = {
  slate: {
    dot: "bg-slate-500",
    label: "bg-slate-500/10 text-slate-700 dark:text-slate-300",
    wash: "bg-slate-500/5 border-slate-500/20",
  },
  blue: {
    dot: "bg-blue-500",
    label: "bg-blue-500/10 text-blue-700 dark:text-blue-300",
    wash: "bg-blue-500/5 border-blue-500/20",
  },
  emerald: {
    dot: "bg-emerald-500",
    label: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    wash: "bg-emerald-500/5 border-emerald-500/20",
  },
  violet: {
    dot: "bg-violet-500",
    label: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
    wash: "bg-violet-500/5 border-violet-500/20",
  },
  amber: {
    dot: "bg-amber-500",
    label: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
    wash: "bg-amber-500/5 border-amber-500/20",
  },
  rose: {
    dot: "bg-rose-500",
    label: "bg-rose-500/10 text-rose-700 dark:text-rose-300",
    wash: "bg-rose-500/5 border-rose-500/20",
  },
  teal: {
    dot: "bg-teal-500",
    label: "bg-teal-500/10 text-teal-700 dark:text-teal-300",
    wash: "bg-teal-500/5 border-teal-500/20",
  },
  orange: {
    dot: "bg-orange-500",
    label: "bg-orange-500/10 text-orange-700 dark:text-orange-300",
    wash: "bg-orange-500/5 border-orange-500/20",
  },
};

const palette = Object.keys(colors) as Array<keyof typeof colors>;
export function columnColor(index: number, color?: string) {
  return palette.find((tone) => tone === color) ?? palette[index % palette.length] ?? "slate";
}
export function labelColor(text: string) {
  let index = 0;
  for (const char of text.toLowerCase()) index = (index * 31 + char.charCodeAt(0)) >>> 0;
  return colors[columnColor(index)].label;
}
