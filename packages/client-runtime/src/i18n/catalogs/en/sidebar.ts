/** The sidebar's chrome: its header, the collapsed rail, destinations and footer. */
import { defineMessages } from "../../messages.ts";

export const sidebarMessages = defineMessages("sidebar", {
  "brand.goToThreads": "Go to threads",
  "brand.versionTooltip": "{name} {stage} · Version {version}",
  "header.statistics": "Statistics",
  "header.openStatistics": "Open statistics",
  "header.settings": "Settings",
  "header.hideSidebar": "Hide sidebar",
  "header.showSidebar": "Show sidebar",
  "mode.showInbox": "Show Inbox sidebar",
  "mode.showProjects": "Show Projects sidebar",
  "mode.switchToInbox": "Switch to Inbox",
  "mode.switchToProjects": "Switch to Projects",
  "newThread.label": "New thread",
  "newThread.needsProject": "Add a project first",
  "destination.tasks": "Tasks",
  "destination.tasksNeedingYou": {
    one: "Tasks, {count} needs you",
    other: "Tasks, {count} need you",
  },
  "destination.issues": "Issues",
  "destination.pullRequests": "Pull requests",
  "destination.projects": "Projects",
  "destination.automations": "Automations",
  "destination.automationsWaiting": {
    one: "Automations, {count} run waiting for approval",
    other: "Automations, {count} runs waiting for approval",
  },
  "account.label": "Account: {handle}",
});
