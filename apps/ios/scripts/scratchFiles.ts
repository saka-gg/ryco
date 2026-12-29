/**
 * The files the app's file browser and viewer are tried on: the ordinary ones, and those that are
 * large, odd or broken.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { deflateSync } from "node:zlib";

const MANY = 3_000;

const README = `# Workspace

A project to look around in, with [a guide](docs/guide.md), [the app's code](src/app.ts#L40) and
[a file that is not in this folder](../../outside.md).

![A gradient](images/gradient.png)

| Part | What it does |
| ---- | ------------ |
| src  | The app      |
| docs | How to use it |

\`\`\`ts
export const answer = 42;
\`\`\`

- [x] Written
- [ ] Read
`;

const code = (lines: number) =>
  Array.from({ length: lines }, (_, index) =>
    index % 8 === 0
      ? `// Step ${index + 1}: what follows adds up what came before.`
      : index % 8 === 5
        ? `  const label${index + 1} = "a long line, so that it does not fit a phone's width: ${"wide ".repeat(12)}end ${index + 1}";`
        : `export const step${index + 1} = (value: number) => value + ${index + 1};`,
  ).join("\n") + "\n";

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, body, check]);
}

function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * (1 + width * 3) + 1 + x * 3;
      rows.set([(x * 255) / width, (y * 255) / height, 160], at);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** One page that says so. */
function pdf(): string {
  const text = "BT /F1 24 Tf 40 700 Td (A page of paper) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return `${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
}

export function writeScratchFiles(folder: string): void {
  const write = (name: string, contents: string | Buffer) => {
    const file = path.join(folder, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  };
  write("README.md", README);
  write("docs/guide.md", "# Guide\n\nBack to [the start](../README.md).\n");
  write("src/app.ts", code(240));
  write("src/lib/deep/util.ts", "export const util = true;\n");
  write("src/lib/deep/helper.swift", 'struct Helper {\n  let name = "helper"\n}\n');
  write("images/gradient.png", png(640, 360));
  write("images/broken.png", "This is no image.\n");
  write("images/page.pdf", pdf());

  write("odd/empty.txt", "");
  // Just below what a machine sends of a text, and far above it.
  write("odd/large.ts", code(9_000).slice(0, 500_000));
  write("odd/five megabytes.txt", "All work and no play.\n".repeat(240_000));
  write(
    "odd/one line.json",
    JSON.stringify(Array.from({ length: 12_000 }, (_, id) => ({ id, name: `row ${id}` }))),
  );
  write("odd/binary", Buffer.from([0, 1, 2, 3, 0, 255, 254, 0, 9, 8, 7]));
  write("odd/vanishes.txt", "Still here.\n");
  write("odd/100% #1 & ünï “quoted” 'name' 日本 👩‍💻.md", "# A name with everything\n");
  write('odd/with "quotes" and spaces.txt', "Quoted.\n");
  fs.symlinkSync("loop-b", path.join(folder, "odd/loop-a"));
  fs.symlinkSync("loop-a", path.join(folder, "odd/loop-b"));
  fs.symlinkSync("..", path.join(folder, "odd/up"));

  for (let index = 0; index < MANY; index += 1) {
    write(`many/entry-${String(index).padStart(4, "0")}.txt`, `${index}\n`);
  }
}
