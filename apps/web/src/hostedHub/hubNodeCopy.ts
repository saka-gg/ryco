export function hubNodeUnreachable(label: string): string {
  return `Could not connect to ${label}. Check that Ryco is running there and try again.`;
}
