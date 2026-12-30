import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import {
  ATLASSIAN_NONE_VALUE,
  atlassianConnectionsFor,
  projectAtlassianLinkFields,
} from "@ryco/client-runtime/projectSettings/atlassianLink";
import type {
  AtlassianConnectionSummary,
  AtlassianProjectLink,
  ProjectId,
  RepositoryIdentity,
} from "@ryco/contracts";

/** The same two requests and mapping for the Expo and native project forms. */
export async function readProjectLink(client: WsRpcClient["atlassian"], projectId: ProjectId) {
  const [connections, link] = await Promise.all([
    client.listConnections(),
    client.getProjectLink({ projectId }),
  ]);
  return { connections, link };
}

export function projectLinkForm(
  connections: readonly AtlassianConnectionSummary[],
  link: AtlassianProjectLink | null,
  repositoryIdentity: RepositoryIdentity | null | undefined,
  suggestFirst: "new-link" | "always" = "new-link",
) {
  // Native treats a saved null as an explicit unlink. Expo keeps suggesting an account.
  const suggest = link === null || suggestFirst === "always";
  const jiraConnections = atlassianConnectionsFor(connections, "jira");
  const bitbucketConnections = atlassianConnectionsFor(connections, "bitbucket");
  return {
    jiraConnections,
    bitbucketConnections,
    fields: projectAtlassianLinkFields({
      link,
      jiraConnections: suggest ? jiraConnections : [],
      bitbucketConnections: suggest ? bitbucketConnections : [],
      repositoryIdentity,
    }),
  };
}

export function connectionChoices(
  connections: readonly AtlassianConnectionSummary[],
  none: string,
) {
  return [
    { value: ATLASSIAN_NONE_VALUE, label: none },
    ...connections.map(({ connectionId, label }) => ({ value: connectionId, label })),
  ];
}
