/**
 * Runs the Hub's UI tests against a Ryco Hub you started for it: signs in, verifies a machine,
 * opens a chat over the encrypted relay and sends to it.
 *
 *   node apps/ios/scripts/e2e-hub.ts \
 *     --hub https://localhost:8443 --certificate ca.pem \
 *     --credentials account.json --approve-command './approve-node.sh' \
 *     [--relying-party localhost] [--simulator <udid>] [--only <Target/Class/test>]
 *
 * For a Hub without a certificate the system trusts, make one first:
 *
 *   node apps/ios/scripts/e2e-hub.ts --hub https://localhost:8443 --create-certificate <directory>
 *
 * writes `server.pem` and `server.key` for the Hub to serve with, and `ca.pem` for --certificate.
 * They are good for a week.
 *
 *   --hub               the Hub's origin; https, as the app accepts nothing else (RYCO_HUB_URL)
 *   --relying-party     its passkey relying party, by default the origin's host
 *                       (RYCO_HUB_RELYING_PARTY)
 *   --certificate       the `ca.pem` made as above; any other is refused. The simulator trusts it
 *                       until the run ends (RYCO_HUB_CERTIFICATE)
 *   --credentials       a JSON file with the `username`, `password` and, if the account has a
 *                       second factor, the `code` to sign in with on the Hub's page
 *                       (RYCO_HUB_CREDENTIALS)
 *   --approve-command   approves the scratch node for that account. A shell command that gets the
 *                       path of what `ryco hub enroll --json` printed as its last argument
 *                       (RYCO_HUB_APPROVE_COMMAND)
 *
 * Use a throwaway Hub and account: the run leaves a node and a phone behind on it.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

import {
  createHubCertificate,
  distrustHubCertificate,
  isHubCertificateOfOurs,
  trustHubCertificate,
} from "./hubCertificate.ts";
import { startScratchNode, type ScratchNode } from "./scratchNode.ts";
import { runUITests, type ControlRequests } from "./uiTests.ts";

// The Hub keeps the nodes of earlier runs.
const NODE_NAME = `Scratch ${process.pid}`;

const { values } = parseArgs({
  options: {
    hub: { type: "string", default: process.env.RYCO_HUB_URL },
    "relying-party": { type: "string", default: process.env.RYCO_HUB_RELYING_PARTY },
    certificate: { type: "string", default: process.env.RYCO_HUB_CERTIFICATE },
    "create-certificate": { type: "string" },
    credentials: { type: "string", default: process.env.RYCO_HUB_CREDENTIALS },
    "approve-command": { type: "string", default: process.env.RYCO_HUB_APPROVE_COMMAND },
    simulator: { type: "string" },
    only: { type: "string", default: "RycoUITests/HubLiveTests" },
  },
});

function required(name: "hub" | "credentials" | "approve-command"): string {
  const value = values[name];
  if (value !== undefined && value !== "") return value;
  console.error(`--${name} is missing. The top of this file says what it is.`);
  process.exit(2);
}

const hub = new URL(required("hub"));
if (values["create-certificate"] !== undefined) {
  const directory = path.resolve(values["create-certificate"]);
  createHubCertificate(directory, hub.hostname);
  console.log(`Made server.pem, server.key and ca.pem in ${directory}`);
  process.exit();
}
const credentials = required("credentials");
const approveCommand = required("approve-command");
const certificate = values.certificate && path.resolve(values.certificate);
if (certificate && !isHubCertificateOfOurs(certificate)) {
  console.error(
    `${certificate} was not made by this script, so no shared simulator should trust it. ` +
      "Make one with --create-certificate.",
  );
  process.exit(2);
}

interface ClientRecord {
  readonly hubOrigin: string;
  readonly accountId: string;
  readonly fingerprint: string;
  readonly createdAt: number;
}

/** The phones that asked this node for approval, or have it. */
async function phones(node: ScratchNode): Promise<ReadonlyArray<ClientRecord>> {
  const listing = JSON.parse(await node.cli("e2ee", "client", "list", "--json")) as {
    readonly records: ReadonlyArray<ClientRecord>;
  };
  return listing.records;
}

/** Every test is a new phone to the node: the last one that came. */
async function phone(node: ScratchNode): Promise<ReadonlyArray<string>> {
  const record = (await phones(node)).toSorted((a, b) => b.createdAt - a.createdAt)[0];
  if (record === undefined) throw new Error("No phone asked the node for approval.");
  const { hubOrigin, accountId, fingerprint } = record;
  return ["--hub-origin", hubOrigin, "--account-id", accountId, fingerprint];
}

/** What the person at the node does, for the tests to ask for. */
const nodeRequests = (node: ScratchNode, fingerprint: string): ControlRequests => ({
  "/require-approval": () =>
    node.cli("e2ee", "policy", "set", "--mode", "require-locally-approved-native-e2ee"),
  "/approve-phone": async () => {
    const key = await phone(node);
    // What Ryco Desktop approves with, and the only thing the code is good for.
    const authority = ["--max-role", "owner", "--capability", "ryco.rpc"];
    return node.cli("e2ee", "client", "approve", ...key, ...authority);
  },
  "/approval-code": async () => {
    const code = await node.cli("e2ee", "client", "approval-qr", ...(await phone(node)), "--json");
    return (JSON.parse(code) as { payload: string }).payload;
  },
  "/safety-number": async () => {
    const record = await node.cli("e2ee", "client", "show", ...(await phone(node)), "--json");
    return (JSON.parse(record) as { safetyNumber: string }).safetyNumber;
  },
  "/node-fingerprint": () => Promise.resolve(fingerprint),
});

async function enroll(node: ScratchNode): Promise<string> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-enroll-"));
  try {
    const file = path.join(directory, "enroll.json");
    const enrollment = await node.cli("hub", "enroll", "--json");
    fs.writeFileSync(file, enrollment, { mode: 0o600 });
    execFileSync("/bin/sh", ["-c", `${approveCommand} "$1"`, "approve", file], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    return (JSON.parse(enrollment) as { fingerprint: string }).fingerprint;
  } finally {
    fs.rmSync(directory, { recursive: true });
  }
}

let addedCertificate = false;

await runUITests({
  simulator: values.simulator,
  only: values.only,
  startNode: () =>
    startScratchNode({ hub: { origin: hub.origin, nodeName: NODE_NAME, certificate } }),
  prepare: async (node, simulator) => {
    const account = JSON.parse(fs.readFileSync(credentials, "utf8")) as Record<string, string>;
    const fingerprint = await enroll(node);
    if (certificate) {
      execFileSync("xcrun", ["simctl", "bootstatus", simulator, "-b"], { stdio: "ignore" });
      addedCertificate = true;
      trustHubCertificate(simulator, certificate);
    }
    return {
      environment: {
        RYCO_E2E_HUB_URL: hub.origin,
        RYCO_E2E_HUB_RELYING_PARTY: values["relying-party"] || hub.hostname,
        RYCO_E2E_HUB_NODE: NODE_NAME,
        RYCO_E2E_HUB_USERNAME: account.username ?? "",
        RYCO_E2E_HUB_PASSWORD: account.password ?? "",
        RYCO_E2E_HUB_CODE: account.code ?? "",
      },
      requests: nodeRequests(node, fingerprint),
    };
  },
  cleanUp: (simulator) => {
    if (!certificate || !addedCertificate) return;
    try {
      distrustHubCertificate(simulator, certificate);
    } finally {
      // Forgets the phone's sign-in and keys.
      execFileSync("xcrun", ["simctl", "keychain", simulator, "reset"], { stdio: "inherit" });
    }
  },
});
