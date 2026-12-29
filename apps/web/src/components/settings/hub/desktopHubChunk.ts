/**
 * The Hub account in the desktop app, its home and its settings, as one chunk.
 * It comes from this computer, and one entry keeps what these share with the
 * app's shell in the shell's own chunks: apart, each would split them further,
 * and every page would load the pieces.
 */
export { DesktopHome } from "../../hostedHub/home/DesktopHome";
export { AddDeviceSettings } from "./AddDeviceSettings";
export { ComputerHubSettings } from "./ComputerHubSettings";
export { ConnectedAppsSettings } from "./ConnectedAppsSettings";
export { DesktopAccountSettings } from "./DesktopAccountSettings";
export { DeviceConnections } from "./DeviceConnections";
