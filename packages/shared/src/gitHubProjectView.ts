export function parseGitHubProjectView(value: string) {
  // Accept only canonical github.com projects URLs; user input never selects an outbound host.
  const match =
    /^https:\/\/github\.com\/(orgs|users)\/([a-z\d][a-z\d-]{0,38})\/projects\/([1-9]\d{0,9})\/views\/([1-9]\d{0,9})\/?$/iu.exec(
      value.trim(),
    );
  if (!match || Number(match[3]) > 2_147_483_647 || Number(match[4]) > 2_147_483_647) return null;
  const kind = match[1]!.toLowerCase();
  const owner = match[2]!;
  return {
    owner,
    project: Number(match[3]),
    view: Number(match[4]),
    ownerType: kind === "orgs" ? ("organization" as const) : ("user" as const),
    url: `https://github.com/${kind}/${owner}/projects/${match[3]}/views/${match[4]}`,
  };
}

export function canonicalGitHubProjectViewUrl(value: string): string | null {
  return parseGitHubProjectView(value)?.url ?? null;
}
