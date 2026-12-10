/** Settings → Git & pull requests: commit style, pull requests, diffs and the source-control hosts. */
import { defineMessages } from "../../messages.ts";

export const settingsSourceControlMessages = defineMessages("settingsSourceControl", {
  "writing.section": "Commit & pull request writing",
  "writing.style.title": "Writing style",
  "writing.style.description":
    "How generated commit messages and pull requests are written. Your instructions still take precedence.",
  "writing.style.unsupported": "Update this node to choose a writing style.",
  "writing.style.inherit": "Uses the device default ({style}).",
  "writing.style.saveFailed": "Could not save the writing style. Try again.",
  "writing.style.option.repository.label": "Repository style",
  "writing.style.option.repository.description":
    "Follow the style of recent commits and merged pull requests.",
  "writing.style.option.conventional.label": "Conventional Commits",
  "writing.style.option.conventional.description":
    "Start commit subjects and pull request titles with a type, such as feat or fix.",
  "writing.style.option.default.label": "Standard",
  "writing.style.option.default.description":
    "Short imperative subjects, and descriptions with Summary and Testing.",
  "writing.commit.title": "Commit message instructions",
  "writing.commit.description":
    "Added to the prompt whenever a commit message is generated. They take precedence over the writing style.",
  "writing.commit.placeholder": "e.g. Describe what changed, not file by file.",
  "writing.commit.resetLabel": "commit message instructions",
  "writing.pr.title": "Pull request instructions",
  "writing.pr.description":
    "Added to the prompt for generated pull request titles and descriptions. They take precedence over the writing style.",
  "writing.pr.placeholder":
    "e.g. Use plain, human-readable language and focus on what really changed. If the UI changed, add a Before / After section.",
  "writing.pr.resetLabel": "pull request instructions",
  "writing.templates.title": "Pull request templates",
  "writing.templates.description":
    "Fill generated pull request descriptions from the repository's template, and offer its templates when you open a pull request.",
  "writing.templates.unsupported": "Update this node to use pull request templates.",
  "writing.templates.resetLabel": "pull request templates",
  "writing.templates.ariaLabel": "Use pull request templates",
  "diff.title": "Diff display",
  "diff.wrap.title": "Diff line wrapping",
  "diff.wrap.description": "Set the default wrap state when the diff panel opens.",
  "diff.wrap.resetLabel": "diff line wrapping",
  "diff.wrap.ariaLabel": "Wrap diff lines by default",
  "diff.whitespace.title": "Hide whitespace changes",
  "diff.whitespace.description":
    "Set whether the diff panel ignores whitespace-only edits by default.",
  "diff.whitespace.resetLabel": "diff whitespace changes",
  "diff.whitespace.ariaLabel": "Hide whitespace changes by default",
  "pr.section": "Git & pull requests",
  "pr.poll.title": "Remote Git status",
  "pr.poll.description":
    "Refresh remote branch and pull request metadata while a repository is open.",
  "pr.poll.resetLabel": "git status polling",
  "pr.poll.ariaLabel": "Git status polling interval",
  "pr.poll.option.0": "Off",
  "pr.poll.option.10000": "10 seconds",
  "pr.poll.option.30000": "30 seconds",
  "pr.poll.option.60000": "1 minute",
  "pr.poll.option.300000": "5 minutes",
  "pr.refresh.title": "PR & workflow updates",
  "pr.refresh.description":
    "Control automatic pull request and workflow refreshes. Automatic is fast after pushes and stops when checks settle.",
  "pr.refresh.resetLabel": "PR and workflow updates",
  "pr.refresh.ariaLabel": "PR and workflow update mode",
  "pr.refresh.option.automatic": "Automatic",
  "pr.refresh.option.reduced": "Reduced",
  "pr.refresh.option.manual": "Manual",
  "pr.links.title": "Pull request links in chat",
  "pr.links.description":
    "Open pull requests from repositories in Ryco on the Pull requests page. Cmd- or Ctrl-click always opens the browser.",
  "pr.links.resetLabel": "pull request links",
  "pr.links.ariaLabel": "Where pull request links open",
  "pr.links.option.ryco": "Ryco",
  "pr.links.option.browser": "Browser",
  "diffStyle.title": "Diff style",
  "diffStyle.description":
    "How code changes appear in the diff viewer. You can also switch from its toolbar.",
  "diffStyle.optionLabel": "{style} diff style",
  "diffStyle.option.stacked.label": "Unified",
  "diffStyle.option.stacked.description": "Removed and added lines together in one column.",
  "diffStyle.option.split.label": "Split",
  "diffStyle.option.split.description": "Compare the original and updated code side by side.",
});
