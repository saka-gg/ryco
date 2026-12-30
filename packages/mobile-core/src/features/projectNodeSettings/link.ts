import { i18n } from "@ryco/client-runtime/i18n";
import { mobileFilesMessages } from "@ryco/client-runtime/i18n/messages/mobileFiles";
import { projectSettingsDialogMessages } from "@ryco/client-runtime/i18n/messages/projectSettingsDialog";
import {
  buildJiraProjectUnlinkInput,
  buildProjectAtlassianLinkSaveInput,
  isJiraLinked,
  type ProjectAtlassianLinkFields,
} from "@ryco/client-runtime/projectSettings/atlassianLink";

import { CommandFailure } from "../../bridge/implement.ts";
import { atlassianConnectionLabel } from "../projects/sections.ts";
import { connectionChoices, projectLinkForm, readProjectLink } from "./atlassian.ts";
import { ChangedReading, text, type Owner } from "./resource.ts";

type Loaded = Awaited<ReturnType<typeof readProjectLink>>;

function labels() {
  const t = i18n.translator(i18n.getSnapshot(), mobileFilesMessages);
  return { none: t("checkout.unlinked"), unknown: t("checkout.noConnection") };
}

export function linkView(entry: { owner: Owner; value: Loaded } | null) {
  const t = text();
  const settings = i18n.translator(i18n.getSnapshot(), projectSettingsDialogMessages);
  const link = entry?.value.link ?? null;
  const { jiraConnections, bitbucketConnections, fields } = projectLinkForm(
    entry?.value.connections ?? [],
    link,
    entry?.owner.project.repositoryIdentity,
  );
  const linked = jiraConnections.length + bitbucketConnections.length > 0;
  const words = labels();
  const choices = (connections: typeof jiraConnections, selected: string) =>
    linked
      ? connectionChoices(connections, words.none).map(({ value, label }) => ({
          id: value,
          label,
          selected: value === selected,
        }))
      : [];
  return {
    title: t("link.title"),
    fields: linked ? fields : null,
    jira: choices(jiraConnections, fields.jiraConnectionValue),
    bitbucket: choices(bitbucketConnections, fields.bitbucketConnectionValue),
    jiraLabel: linked
      ? atlassianConnectionLabel(fields.jiraConnectionValue, jiraConnections, words)
      : "",
    bitbucketLabel: linked
      ? atlassianConnectionLabel(fields.bitbucketConnectionValue, bitbucketConnections, words)
      : "",
    unlink:
      linked && isJiraLinked(link)
        ? {
            label: settings("atlassian.unlinkJira"),
            title: t("link.unlinkTitle"),
            detail: t("link.unlinkDetail"),
            confirm: t("link.unlinkConfirm"),
          }
        : null,
    texts: {
      jira: t("link.jira"),
      jiraDetail: t("link.jiraDetail"),
      jiraPicker: settings("atlassian.jiraConnection"),
      keys: settings("atlassian.jiraProjectKeys"),
      keysHint: t("link.keysHint"),
      bitbucket: t("link.bitbucket"),
      bitbucketDetail: t("link.bitbucketDetail"),
      bitbucketPicker: settings("atlassian.bitbucketConnection"),
      workspace: settings("atlassian.bitbucketWorkspace"),
      slug: settings("atlassian.bitbucketRepoSlug"),
      advanced: t("link.advanced"),
      hideAdvanced: t("link.hideAdvanced"),
      issueType: settings("atlassian.defaultIssueType"),
      issueTypeHint: settings("atlassian.defaultIssueTypePlaceholder"),
      branch: settings("atlassian.branchTemplate"),
      commit: settings("atlassian.commitTemplate"),
      pullRequest: settings("atlassian.pullRequestTitleTemplate"),
      templatesHint: t("link.templatesHint", {
        key: "{issueKey}",
        summary: "{summary}",
        slug: "{titleSlug}",
      }),
      smartLinks: t("link.smartLinks"),
      smartDetail: t("link.smartDetail"),
      attach: t("link.attach"),
      attachDetail: t("link.attachDetail"),
      footer: t("link.footer"),
      save: t("save"),
    },
  };
}

/** Re-read before replacing the whole mapping. This RPC has no server-side compare-and-set. */
export async function saveLink(
  owner: Owner,
  saved: Loaded,
  check: () => void,
  fields: ProjectAtlassianLinkFields | null,
) {
  const projectId = owner.project.id;
  const client = owner.client.atlassian;
  const offered = (reading: Loaded) => {
    const { jiraConnections, bitbucketConnections } = projectLinkForm(
      reading.connections,
      reading.link,
      owner.project.repositoryIdentity,
    );
    if (jiraConnections.length === 0 && bitbucketConnections.length === 0) return false;
    if (!fields) return isJiraLinked(reading.link);
    return (
      connectionChoices(jiraConnections, "").some(
        ({ value }) => value === fields.jiraConnectionValue,
      ) &&
      connectionChoices(bitbucketConnections, "").some(
        ({ value }) => value === fields.bitbucketConnectionValue,
      )
    );
  };
  if (!offered(saved)) throw new CommandFailure("failed", text()("stale"));
  const existing = saved.link;
  const build = () => {
    if (!fields) return buildJiraProjectUnlinkInput({ projectId, existing });
    try {
      return buildProjectAtlassianLinkSaveInput({ projectId, existing, fields });
    } catch {
      throw new CommandFailure("failed", text()("link.invalid"));
    }
  };
  const input = build();
  const latest = await readProjectLink(client, projectId);
  check();
  if (JSON.stringify(existing) !== JSON.stringify(latest.link) || !offered(latest)) {
    throw new ChangedReading();
  }
  return client.saveProjectLink(input);
}
