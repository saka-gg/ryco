import {
  SAVED_ENVIRONMENT_FAILURE_MESSAGES,
  type SavedEnvironmentFailure,
} from "@ryco/client-runtime/connection/connectFailure";
import { i18n, sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileConnectionMessages } from "@ryco/client-runtime/i18n/messages/mobileConnection";

/** Expo keeps the original English when calling shared models without a translator. */
export const englishConnectionText = sourceTranslator(mobileConnectionMessages);
export type ConnectionText = typeof englishConnectionText;
export const connectionText = () => i18n.translator(i18n.getSnapshot(), mobileConnectionMessages);

export function connectionTexts(t = connectionText()) {
  return {
    pairDirect: t("ui.pairDirect"),
    pairMachine: t("ui.pairMachine"),
    refreshFailed: t("ui.refreshFailed"),
    openMachine: t("ui.openMachine"),
    readFailed: t("ui.readFailed"),
    pairFailed: t("ui.pairFailed"),
    cancelFailed: t("ui.cancelFailed"),
    previous: t("ui.previous"),
    replacement: t("ui.replacement"),
    address: t("ui.address"),
    cancel: t("ui.cancel"),
    typeInstead: t("ui.typeInstead"),
    pairingURL: t("ui.pairingURL"),
    lanHost: t("ui.lanHost"),
    tailscaleHost: t("ui.tailscaleHost"),
    code: t("ui.code"),
    codeHint: t("ui.codeHint"),
    pair: t("ui.pair"),
    pairing: t("ui.pairing"),
    scan: t("ui.scan"),
    scanHint: t("ui.scanHint"),
    noCamera: t("ui.noCamera"),
    cancelScan: t("ui.cancelScan"),
    permission: t("ui.permission"),
    openSettings: t("ui.openSettings"),
    camera: t("ui.camera"),
    renameHint: t("ui.renameHint"),
    access: t("ui.access"),
    pairingClients: t("ui.pairingClients"),
    danger: t("ui.danger"),
    forget: t("ui.forget"),
    connection: t("ui.connection"),
    settings: t("ui.settings"),
    providers: t("ui.providers"),
    agents: t("ui.agents"),
    work: t("ui.work"),
    system: t("ui.system"),
    appearance: t("ui.appearance"),
    name: t("ui.name"),
    deviceIcon: t("ui.deviceIcon"),
    machineName: t("ui.machineName"),
    save: t("ui.save"),
    rename: t("ui.rename"),
    iconHint: t("ui.iconHint"),
    pairingAndClients: t("ui.pairingAndClients"),
    links: t("ui.links"),
    linkHint: t("ui.linkHint"),
    addDevice: t("ui.addDevice"),
    addDeviceHint: t("ui.addDeviceHint"),
    share: t("ui.share"),
    copyLink: t("ui.copyLink"),
    revoking: t("ui.revoking"),
    revoke: t("ui.revoke"),
    clients: t("ui.clients"),
    removing: t("ui.removing"),
    remove: t("ui.remove"),
    removeOthers: t("ui.removeOthers"),
    network: t("ui.network"),
    networkAccess: t("ui.networkAccess"),
    tailscale: t("ui.tailscale"),
    on: t("ui.on"),
    off: t("ui.off"),
    codeMayWork: t("ui.codeMayWork"),
    createFailed: t("ui.createFailed"),
    another: t("ui.another"),
    done: t("ui.done"),
    phone: t("ui.phone"),
    computer: t("ui.computer"),
    showFailed: t("ui.showFailed"),
    reach: t("ui.reach"),
    retry: t("ui.retry"),
    creating: t("ui.creating"),
    newCode: t("ui.newCode"),
    noQR: t("ui.noQR"),
    shareLink: t("ui.shareLink"),
    copyAddress: t("ui.copyAddress"),
    copyCode: t("ui.copyCode"),
    scanInstructions: t("ui.scanInstructions"),
    desktopInstructions: t("ui.desktopInstructions"),
    optionalName: t("ui.optionalName"),
    nameExample: t("ui.nameExample"),
    deviceName: t("ui.deviceName"),
    namedCode: t("ui.namedCode"),
  };
}

/** Keep an explanation the node supplied. Translate only the runtime's own defaults. */
export function failureText({ kind, message }: SavedEnvironmentFailure) {
  return message === SAVED_ENVIRONMENT_FAILURE_MESSAGES[kind]
    ? connectionText()(`failure.${kind}`)
    : message;
}
