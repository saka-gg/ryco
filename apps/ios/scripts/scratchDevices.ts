/**
 * The simulators of a scratch node: a made-up Mac the node reaches over SSH, whose devices play
 * the recorded screen the decoder's tests use and write down what they are asked to do. Nothing of
 * it touches this Mac's own simulators.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { startDeviceHostSession } from "../../server/src/device/deviceHostWorker.ts";
import { FakeDeviceBackend } from "../../server/src/device/FakeDeviceBackend.ts";

const RECORDING = path.resolve(
  import.meta.dirname,
  "../Packages/RycoPlatform/Tests/RycoPlatformTests/Fixtures/device.h264",
);
const FRAMES_PER_SECOND = 10;
/** Names no simulator of this Mac has: a test that picks by name can never start a real one. */
const DEVICES = [
  { udid: "SCRATCH-1", name: "Demo iPhone", runtime: "iOS 26.0" },
  { udid: "SCRATCH-2", name: "Demo iPad", runtime: "iOS 26.0" },
];

/**
 * What the scratch server needs so that it sees those devices and none of this Mac: programs to
 * put before its PATH, and the file that names the Mac.
 */
export function writeScratchDevices(root: string): {
  readonly programs: string;
  readonly hosts: string;
} {
  const programs = path.join(root, "bin");
  fs.mkdirSync(programs);
  const script = [process.execPath, import.meta.filename, scratchDeviceLog(root)];
  const program = (name: string, line: string) =>
    fs.writeFileSync(path.join(programs, name), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
  program("ssh", `exec ${script.map((part) => JSON.stringify(part)).join(" ")}`);
  for (const name of ["xcrun", "adb"]) program(name, "exit 1");
  // The server asks a login shell for its PATH, whose own folders would come first.
  const profile = `export PATH=${JSON.stringify(programs)}:"$PATH"\n`;
  for (const name of [".profile", ".bash_profile", ".zprofile", ".zshrc"]) {
    fs.writeFileSync(path.join(root, name), profile);
  }
  const hosts = path.join(root, "device-hosts.json");
  const host = { name: "Studio", target: "studio.example.invalid", executable: "/opt/ryco" };
  fs.writeFileSync(hosts, JSON.stringify([host]));
  return { programs, hosts };
}

export const scratchDeviceLog = (root: string) => path.join(root, "devices.jsonl");

/** The recording's pictures. Each starts with a delimiter; the first one brings the stream's setup. */
function readPictures(): ReadonlyArray<Buffer> {
  const stream = fs.readFileSync(RECORDING);
  const starts: Array<number> = [];
  const delimiter = Buffer.from([0, 0, 0, 1, 9]);
  for (let at = stream.indexOf(delimiter); at >= 0; at = stream.indexOf(delimiter, at + 1)) {
    starts.push(at);
  }
  return starts.map((start, index) => stream.subarray(start, starts[index + 1]));
}

/** The units of a picture that describe the stream: its sequence and picture parameters. */
function configurationOf(picture: Buffer): Buffer {
  const mark = Buffer.from([0, 0, 1]);
  const units: Array<Buffer> = [];
  for (let at = picture.indexOf(mark); at >= 0;) {
    const next = picture.indexOf(mark, at + 3);
    const kind = picture[at + 3]! & 0x1f;
    let end = next < 0 ? picture.length : next;
    while (end > at + 3 && picture[end - 1] === 0) end -= 1;
    if (kind === 7 || kind === 8) {
      units.push(Buffer.from([0]), picture.subarray(at, end));
    }
    at = next;
  }
  return Buffer.concat(units);
}

async function serveDevices(log: string): Promise<void> {
  const backend = new FakeDeviceBackend({ devices: DEVICES });
  const pictures = readPictures();
  const configuration = configurationOf(pictures[0]!);
  const next = new Map<string, number>();
  let written = 0;
  const session = await startDeviceHostSession(backend, process.stdin, process.stdout);
  const timer = setInterval(() => {
    for (const { udid } of DEVICES) {
      if (!backend.hasStream(udid)) {
        next.delete(udid);
        continue;
      }
      const index = next.get(udid) ?? 0;
      if (index === 0) backend.emitFrame(udid, { codecConfig: true, data: configuration });
      backend.emitFrame(udid, { keyframe: index === 0, data: pictures[index]! });
      next.set(udid, (index + 1) % pictures.length);
    }
    const asked = backend.calls.slice(written);
    written = backend.calls.length;
    if (asked.length > 0) {
      fs.appendFileSync(log, asked.map((call) => `${JSON.stringify(call)}\n`).join(""));
    }
  }, 1000 / FRAMES_PER_SECOND);
  await session.done;
  clearInterval(timer);
}

if (import.meta.main) await serveDevices(process.argv[2]!);
