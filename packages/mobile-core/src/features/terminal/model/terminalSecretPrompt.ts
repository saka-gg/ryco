/** Enough of the end of the output to hold a prompt with its colors. */
export const PROMPT_TAIL_UNITS = 1_024;

/* oxlint-disable no-control-regex -- these are the sequences a terminal reads as commands */
const SEQUENCES =
  /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[ -/]*[0-~]/gu;
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu;
/* oxlint-enable no-control-regex */

/**
 * "Password:", "[sudo] password for ada:", "Enter passphrase for key '…':", "Passwort:". The words
 * are what ssh, sudo, git, gpg, the package managers and the sign-in tools print in English and
 * German; what follows them may only be a place, never another sentence.
 */
const SECRET_PROMPT =
  /(?:pass ?word|pass ?phrase|passcode|passwort|kennwort|passphrase|\bpin\b|\botp\b|one[- ]time (?:code|password)|verification code|verifizierungscode|bestätigungscode|sicherheitscode|security code|auth(?:entication|enticator)? code|two[- ]factor|2fa|(?:access|api|personal access|auth) (?:token|key)|secret(?: key)?)(?:[^.!?\n]|\.(?=\S)){0,160}[:?>]\s*$/iu;

/**
 * Whether the output ends in a prompt for a password or a code.
 *
 * The machine does not say when a program turned the echo off, so this reads what the program
 * printed. It only makes the phone more careful: what is typed is never shown or kept in any case.
 */
export function endsInSecretPrompt(tail: string): boolean {
  const text = tail.replace(SEQUENCES, "").replace(CONTROLS, "");
  const line = text.slice(Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1);
  return SECRET_PROMPT.test(line);
}
