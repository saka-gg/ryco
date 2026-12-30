import { defineMessages } from "../../messages.ts";

export const mobileProjectCloneMessages = defineMessages("mobileProjectClone", {
  "add.folder": "Add this folder",
  "add.clone": "Clone to {machine}",
  "add.copy": "Choose what to copy",
  "add.link": "Link this folder",
  title: "Clone a repository",
  repository: "Repository",
  hint: "Use an HTTPS or SSH URL without a password.",
  folder: "Folder on {machine}",
  choose: "Clone into this folder",
  cancel: "Cancel",
  starting: "Starting…",
  loading: "Finding the project folder…",
  missing: "Select a machine to clone to.",
  unsupported: "Update Ryco on {machine} to clone a repository.",
  offline: "Reconnect {machine} to clone a repository.",
  denied: "Your access to {machine} doesn’t allow cloning.",
  invalid: "Check the repository URL. Use HTTPS or SSH without credentials in the URL.",
  path: "Choose a different destination folder.",
  changed: "The destination changed. Check the folder and try again.",
  busy: "A clone is already starting on {machine}.",
  failed: "Couldn’t confirm the clone on {machine}. Check the destination before trying again.",
  tracking:
    "The machine started cloning, but progress is unavailable. Check the project on {machine}.",
});
