// Hermes does not consistently implement Intl compact notation across iOS runtimes.
export const compact = (value: number) => {
  const tier =
    Math.abs(value) >= 1e9
      ? ([1e9, "B"] as const)
      : Math.abs(value) >= 1e6
        ? ([1e6, "M"] as const)
        : Math.abs(value) >= 1e3
          ? ([1e3, "K"] as const)
          : ([1, ""] as const);
  return `${Number((value / tier[0]).toFixed(1))}${tier[1]}`;
};

export const money = (value: number | null) =>
  value === null
    ? "—"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 2,
      }).format(value);

export const integer = (value: number) => Math.round(value).toLocaleString("en-US");

export const duration = (ms: number) => {
  if (ms <= 0) return "0m";
  if (Math.round(ms / 1000) < 60) return `${Math.round(ms / 1000)}s`;
  const minutes = Math.round(ms / 60000);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

export const dayLabel = (date: string) => {
  const [, month, day] = date.split("-");
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(month) - 1]} ${Number(day)}`;
};
