import { describe, expect, it } from "vite-plus/test";

import { endsInSecretPrompt } from "./terminalSecretPrompt.ts";

describe("prompts for a password or a code", () => {
  it.each([
    "$ sudo ls\r\nPassword:",
    "[sudo] password for ada: ",
    "[sudo] Passwort für ada: ",
    "\u001b[1mEnter passphrase for key '/home/ada/.ssh/id_ed25519':\u001b[0m ",
    "ada@example.test's password: ",
    "Password for 'https://ada@example.test': ",
    "\u001b]0;login\u0007Kennwort: ",
    "? Paste your authentication token: ".replace("authentication", "access"),
    "Enter PIN for authenticator: ",
    "Verification code: ",
    "First line\r\n? One-time code? ",
  ])("knows %j", (output) => {
    expect(endsInSecretPrompt(output)).toBe(true);
  });

  it.each([
    "",
    "ada@studio ryco % ",
    "Password:\r\n",
    "Password:\r\nSorry, try again.\r\n$ ",
    "Your password was changed. Continue? ",
    "Continue? [y/N] ",
    "spinning: ",
    "$ grep password notes.txt",
  ])("leaves %j alone", (output) => {
    expect(endsInSecretPrompt(output)).toBe(false);
  });
});
