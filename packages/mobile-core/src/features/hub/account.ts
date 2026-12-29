import {
  hostedAccountStore,
  hostedHubController,
  hostedHubStore,
  hostedRecoveryCodeDisplayStore,
} from "@ryco/client-runtime/authorization";
import { ACCOUNT_E2EE_TRUST_EXPLANATION } from "@ryco/client-runtime/machineAccess/accountE2eeDevices";
import { NATIVE_E2EE_DEVICE_LABEL_MAX_CHARS } from "@ryco/contracts/native-e2ee";

import { subscribeAll } from "../../bridge/source.ts";
import {
  getMobileNativeDeviceSecurityStatus,
  subscribeMobileNativeE2eeEnrollment,
} from "../../hostedHub/e2eeEnrollment.ts";
import { isMobileHostedModeAvailable } from "../../hostedHub/runtimeAvailability.ts";
import type { AccountPageState } from "./contract.ts";
import { ACCOUNT_WORDS, channelStatus, confirmation, readHubState } from "./hubSession.ts";
import {
  deriveHostedAccountManagementView,
  hostedAccountDraftSurvives,
  leaseHostedRecoveryCodeDisplay,
  type HostedAccountManagementView,
  type HostedAccountPromptDraft,
  type HostedAccountPromptView,
  type HostedAccountSection,
  type HostedTotpEnrollmentView,
} from "./model/hostedAccountModel.ts";
import { deriveHostedAccountView, hostedStateErrorMessage } from "./model/hostedAuthModel.ts";
import {
  deriveEncryptedDevicesView,
  RENAME_ENCRYPTED_DEVICE_COPY,
  requireCommitted,
  revokeEncryptedDeviceConfirm,
  type EncryptedDeviceRow,
} from "./model/encryptedDevicesModel.ts";

type Section = AccountPageState["sections"][number];
type Item = Section["items"][number];

/** What the person asked for is not on the page now. */
export class NotOffered extends Error {
  constructor() {
    super("This is no longer available. Try again.");
  }
}

const nothing = () => undefined;
const timestamps = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

let draft: HostedAccountPromptDraft | null = null;
/** Counts how often the core emptied what the person had entered, as after a refused code. */
let clears = 0;
/** While the person's own typing goes in; what they empty themselves is not a clear. */
let isTyping = false;
let open = 0;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of [...listeners]) listener();
};

const setDraft = (next: HostedAccountPromptDraft | null): void => {
  if (
    !isTyping &&
    next !== null &&
    draft?.generation === next.generation &&
    (["text", "secondary", "stepUpCode"] as const).some(
      (key) => draft?.[key] !== "" && next[key] === "",
    )
  ) {
    clears += 1;
  }
  draft = next;
  changed();
};

const management = (): HostedAccountManagementView =>
  deriveHostedAccountManagementView({
    state: hostedHubStore.getState(),
    accountState: hostedAccountStore.getState(),
    draft,
    actions: hostedHubController,
    readAccountState: () => hostedAccountStore.getState(),
    readHubState: () => hostedHubStore.getState(),
    readDraft: () => draft,
    onDraftChange: setDraft,
  });

const devicesView = () => {
  const { e2eeDevices, e2eeDevicesStatus, actionStatus } = hostedAccountStore.getState();
  return deriveEncryptedDevicesView({
    devices: e2eeDevices ?? [],
    status: e2eeDevicesStatus ?? "idle",
    actionStatus,
    formatTime: (value) => timestamps.format(new Date(value)),
  });
};

const sessionView = () => {
  const state = readHubState();
  return deriveHostedAccountView({
    state,
    hostedModeAvailable: isMobileHostedModeAvailable(),
    e2eeStatus: channelStatus(state.selectedNode?.environmentId ?? null),
    nativeDeviceSecurityStatus: getMobileNativeDeviceSecurityStatus(),
    onSignIn: nothing,
    actionStatus: hostedAccountStore.getState().actionStatus,
  });
};

const rowsOf = (section: HostedAccountSection): Section["rows"] =>
  section.rows.map(({ id, label, destructive, disabled }) => ({
    id,
    label,
    destructive,
    isEnabled: !disabled,
  }));

const sectionOf = (
  section: HostedAccountSection,
  items: ReadonlyArray<Item> = [],
  empty: string | null = null,
): Section => ({
  id: section.id,
  title: section.title,
  status: section.status,
  footnote: section.footnote,
  empty,
  items: [...items],
  rows: rowsOf(section),
});

const deviceItem = (row: EncryptedDeviceRow): Item => ({
  id: row.key,
  title: row.title,
  detail: row.detail,
  status: { label: row.statusLabel, tone: row.active ? "success" : "neutral" },
  facts: row.facts.map((fact) => ({
    label: fact.label,
    value: fact.value,
    isFingerprint: fact.fingerprint === true,
  })),
  rename: row.active
    ? {
        label: "Rename",
        title: RENAME_ENCRYPTED_DEVICE_COPY.title,
        message: RENAME_ENCRYPTED_DEVICE_COPY.description,
        maxLength: NATIVE_E2EE_DEVICE_LABEL_MAX_CHARS,
        isEnabled: row.canChange,
      }
    : null,
  remove: row.active
    ? {
        label: "Revoke",
        isEnabled: row.canChange,
        confirm: confirmation(revokeEncryptedDeviceConfirm(row.title)),
      }
    : null,
});

/** Longer than any address of an authenticator, and still a code that can be scanned. */
const MAX_CODE_LENGTH = 1024;

const authenticatorSetup = ({ provisioningUri, secretBase32 }: HostedTotpEnrollmentView) => ({
  code:
    provisioningUri !== "" && provisioningUri.length <= MAX_CODE_LENGTH ? provisioningUri : null,
  codeLabel: "Two-factor setup QR code",
  noCode: "This setup key could not be drawn as a code. Enter it by hand instead.",
  key: secretBase32,
  keyLabel: "Setup key",
  copyLabel: "Copy setup key",
});

const promptOf = (prompt: HostedAccountPromptView): NonNullable<AccountPageState["prompt"]> => ({
  id: prompt.id,
  title: prompt.title,
  message: prompt.message,
  notice: prompt.notice,
  // What was typed stays in the screen: the core never sends it back.
  fields: prompt.fields.map((field) => ({
    id: field.key,
    label: field.label,
    placeholder: field.placeholder,
    isSecret: field.secureTextEntry,
    keyboard: field.keyboardType,
    maxLength: field.maxLength,
    isEmpty: field.value === "",
  })),
  clears,
  setup: prompt.enrollment === null ? null : authenticatorSetup(prompt.enrollment),
  error: prompt.errorMessage,
  busy: prompt.busy,
  submit:
    prompt.submit === null
      ? null
      : {
          label: prompt.submit.label,
          destructive: prompt.submit.destructive,
          isEnabled: !prompt.submit.disabled,
        },
  dismissLabel: prompt.dismiss.label,
  cancelLabel: prompt.cancel?.label ?? null,
});

export function readAccountPage(): AccountPageState {
  const view = management();
  const session = sessionView();
  const devices = devicesView();
  const messages = [view.securityMessage, view.externalIdentityMessage, devices.notice];
  return {
    loading: false,
    sections: view.available
      ? [
          ...view.sections.map((section) =>
            section.id !== "passkeys"
              ? sectionOf(section)
              : sectionOf(
                  section,
                  view.passkeyRows.map((row) => ({
                    id: row.id,
                    title: row.label,
                    detail: row.detail,
                    status: row.tone,
                    facts: [],
                    rename: null,
                    // Removing one asks in the prompt.
                    remove:
                      row.revoke === undefined
                        ? null
                        : { label: "Remove", isEnabled: true, confirm: null },
                  })),
                  view.passkeysEmptyDetail,
                ),
          ),
          {
            id: "devices",
            title: "Encrypted devices",
            status: null,
            footnote: `${ACCOUNT_E2EE_TRUST_EXPLANATION} A new signed-in Desktop or mobile app enrolls its own keys; private keys stay on that device.`,
            empty:
              devices.empty === null
                ? null
                : devices.loading
                  ? devices.empty.title
                  : `${devices.empty.title}. ${devices.empty.detail}`,
            items: devices.rows.map(deviceItem),
            rows: [],
          },
        ]
      : [],
    deleteAccount: view.deleteAccount === null ? null : sectionOf(view.deleteAccount),
    error: view.errorMessage,
    messages: view.available ? messages.filter((message) => message !== null) : [],
    retryLabel:
      view.securityRetry !== null || view.externalIdentityRetry !== null ? "Try again" : null,
    recoveryCodes:
      session.dismissRecoveryCodes === null
        ? null
        : { codes: [...session.recoveryCodes], label: session.dismissRecoveryCodes.label },
    prompt: view.prompt === null ? null : promptOf(view.prompt),
    words: ACCOUNT_WORDS,
  };
}

/** Reads, not changes: each asks once however often it is called, and nothing while signed out. */
async function refresh(force: boolean): Promise<void> {
  if (!isMobileHostedModeAvailable()) return;
  if (hostedHubStore.getState().accountStatus !== "authenticated") return;
  const options = force ? { force } : undefined;
  await Promise.allSettled([
    hostedHubController.refreshPasskeys(options),
    hostedHubController.refreshAccountSecurity(options),
    hostedHubController.refreshExternalIdentityConfiguration(options),
    hostedHubController.refreshE2eeDevices(options),
  ]);
}

export function subscribeAccountPage(listener: () => void): () => void {
  open += 1;
  // The Hub's new codes can be shown only while a screen that shows them is open.
  const release = leaseHostedRecoveryCodeDisplay(hostedHubController);
  const session = () => {
    const state = hostedHubStore.getState();
    return `${state.accountStatus} ${String(hostedStateErrorMessage(state) === null)}`;
  };
  let asked = "";
  const load = () => {
    if (asked === session()) return;
    asked = session();
    void refresh(false);
  };
  const stop = subscribeAll(
    [
      (next) => {
        listeners.add(next);
        return () => listeners.delete(next);
      },
      (next) => hostedHubStore.subscribe(next),
      (next) => hostedAccountStore.subscribe(next),
      (next) => hostedRecoveryCodeDisplayStore.subscribe(next),
      subscribeMobileNativeE2eeEnrollment,
    ],
    () => {
      // A question belongs to the session it was asked in.
      if (draft !== null && !hostedAccountDraftSurvives(hostedHubStore.getState())) draft = null;
      load();
      listener();
    },
  );
  load();
  return () => {
    stop();
    release();
    open -= 1;
    if (open === 0) draft = null;
  };
}

export const refreshAccountPage = () => refresh(true);

/** Opens the question behind a row of the page. */
export function openAccountPrompt(id: string): void {
  const view = management();
  const sections = [...view.sections, ...(view.deleteAccount ? [view.deleteAccount] : [])];
  const row = sections.flatMap((section) => section.rows).find((entry) => entry.id === id);
  if (row === undefined || row.disabled) throw new NotOffered();
  row.run();
}

/** Opens the question for a passkey; revokes a device, which was asked before. */
export async function removeAccountItem(id: string): Promise<void> {
  const passkey = management().passkeyRows.find((row) => row.id === id);
  if (passkey?.revoke !== undefined) return passkey.revoke();
  const { device } = changeableDevice(id);
  requireCommitted(
    await hostedHubController.revokeE2eeDevice(device.enrollmentId, {
      expectedEnrollmentRevision: device.enrollmentRevision,
      reasonCode: "owner_requested",
    }),
  );
}

export async function renameAccountItem(id: string, label: string): Promise<void> {
  const { device } = changeableDevice(id);
  requireCommitted(
    await hostedHubController.renameE2eeDevice(device.enrollmentId, {
      expectedEnrollmentRevision: device.enrollmentRevision,
      deviceLabel: label.trim(),
    }),
  );
}

function changeableDevice(id: string): EncryptedDeviceRow {
  const row = management().available ? devicesView().rows.find((entry) => entry.key === id) : null;
  if (row?.canChange !== true) throw new NotOffered();
  return row;
}

type Texts = ReadonlyArray<{ readonly id: string; readonly text: string }>;

/** Puts what the person entered in the question they see. False once it is another one. */
export function editAccountPrompt(id: string, texts: Texts): boolean {
  if (draft?.id !== id) return false;
  isTyping = true;
  try {
    for (const { id: key, text } of texts) {
      management()
        .prompt?.fields.find((field) => field.key === key)
        ?.onChangeText(text);
    }
  } finally {
    isTyping = false;
  }
  return true;
}

export function submitAccountPrompt(id: string, texts: Texts): void {
  if (!editAccountPrompt(id, texts)) throw new NotOffered();
  const submit = management().prompt?.submit;
  if (submit === null || submit === undefined || submit.disabled) throw new NotOffered();
  submit.run();
}

/** Closes the question, or stops waiting for what it started. */
export function dismissAccountPrompt(id: string): void {
  if (draft?.id !== id) return;
  const prompt = management().prompt;
  (prompt?.cancel ?? prompt?.dismiss)?.run();
}

/** The person has the codes; they are not shown again. */
export function dismissRecoveryCodes(): void {
  sessionView().dismissRecoveryCodes?.run();
}
