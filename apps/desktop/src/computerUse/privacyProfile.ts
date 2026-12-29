import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { dialog, type BrowserWindow } from "electron";
import { MAC_PROFILE_SERVICES, type MacProfileService } from "@ryco/contracts";
import * as Schema from "effect/Schema";

const decode = Schema.decodeUnknownSync(Schema.Array(Schema.Literals(MAC_PROFILE_SERVICES)));
export function profileServices(input: unknown): readonly MacProfileService[] {
  const values = decode(input);
  if (!values.length || values.length !== new Set(values).size)
    throw new Error("Choose one or more distinct privacy services.");
  return values;
}

interface SignedApp {
  id: string;
  requirement: string;
}

export function signatureIdentity(output: string): SignedApp {
  const id = /^Identifier=([a-zA-Z0-9.-]+)$/m.exec(output)?.[1];
  const requirement = /^designated => (.+)$/m.exec(output)?.[1]?.trim();
  if (
    !id ||
    !requirement ||
    !requirement.includes("anchor apple") ||
    !requirement.includes('identifier "' + id + '"')
  )
    throw new Error("Select an Apple or Developer ID signed app with a stable signing identity.");
  return { id, requirement };
}

async function chooseSignedApp(window: BrowserWindow, title: string): Promise<SignedApp | null> {
  const selection = await dialog.showOpenDialog(window, {
    title,
    defaultPath: "/Applications",
    properties: ["openFile"],
    filters: [{ name: "Applications", extensions: ["app"] }],
  });
  const path = selection.filePaths[0];
  if (selection.canceled || !path) return null;
  if (!path.endsWith(".app") || !path.startsWith("/") || /[\r\n]/.test(path))
    throw new Error("Select an application bundle.");
  const execute = promisify(execFile);
  await execute("/usr/bin/codesign", ["--verify", "--strict", "-R=anchor apple generic", path], {
    timeout: 30000,
  });
  const result = await execute("/usr/bin/codesign", ["-d", "--verbose=2", "-r-", path], {
    timeout: 10000,
  });
  return signatureIdentity(result.stdout + "\n" + result.stderr);
}

// Apple PPPC, macOS device channel only. Do not mix Allowed and Authorization.
// https://github.com/apple/device-management/blob/release/mdm/profiles/com.apple.TCC.configuration-profile-policy.yaml
export function makePrivacyProfile(input: unknown, app: SignedApp, receiver?: SignedApp) {
  const services = profileServices(input);
  if (services.includes("AppleEvents") && (!receiver || receiver.id === app.id))
    throw new Error("Choose a separate Automation target.");
  const identifier = "com.ryco.privacy." + app.id;
  const grants = services.map(
    (service) =>
      [
        service,
        [
          {
            Identifier: app.id,
            IdentifierType: "bundleID",
            CodeRequirement: app.requirement,
            Authorization: "Allow",
            ...(service === "AppleEvents" && receiver
              ? {
                  AEReceiverIdentifier: receiver.id,
                  AEReceiverIdentifierType: "bundleID",
                  AEReceiverCodeRequirement: receiver.requirement,
                }
              : {}),
          },
        ],
      ] as const,
  );
  return {
    PayloadType: "Configuration",
    PayloadVersion: 1,
    PayloadScope: "System",
    PayloadIdentifier: identifier,
    PayloadUUID: randomUUID(),
    PayloadDisplayName: "Ryco privacy policy for " + app.id,
    PayloadContent: [
      {
        PayloadType: "com.apple.TCC.configuration-profile-policy",
        PayloadVersion: 1,
        PayloadIdentifier: identifier + ".pppc",
        PayloadUUID: randomUUID(),
        PayloadDisplayName: "Privacy preferences for " + app.id,
        Services: Object.fromEntries(grants),
      },
    ],
  };
}

/** Only local settings can invoke this. Neither paths nor signing rules come from IPC. */
export async function exportPrivacyProfile(
  window: BrowserWindow,
  input: unknown,
): Promise<string | null> {
  const services = profileServices(input);
  const app = await chooseSignedApp(window, "Choose the app that needs access");
  if (!app) return null;
  const receiver = services.includes("AppleEvents")
    ? await chooseSignedApp(window, "Choose the one app it may control with Automation")
    : undefined;
  if (receiver === null) return null;
  const profile = makePrivacyProfile(services, app, receiver);
  const xml = execFileSync("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", "-"], {
    input: JSON.stringify(profile),
    timeout: 5000,
  });
  const destination = await dialog.showSaveDialog(window, {
    title: "Export managed Mac privacy profile",
    message: [
      app.id,
      ...services.map((service) =>
        service === "AppleEvents" ? "Automation → " + receiver?.id : service,
      ),
    ].join("\n"),
    defaultPath: app.id + ".mobileconfig",
    filters: [{ name: "Configuration profile", extensions: ["mobileconfig"] }],
  });
  if (destination.canceled || !destination.filePath) return null;
  await writeFile(destination.filePath, xml, { mode: 0o600 });
  return app.id;
}
