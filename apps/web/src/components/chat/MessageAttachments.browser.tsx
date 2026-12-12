import "../../index.css";
import { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

const { readChunk, connection } = vi.hoisted(() => {
  const readChunk = vi.fn();
  // Each test is a new connection: what one learns about its server stays with it.
  const connection = { readChunk: (input: unknown) => readChunk(input) };
  return { readChunk, connection };
});
vi.mock("../../environmentApi", () => ({
  ensureEnvironmentApi: vi.fn(),
  createEnvironmentApi: vi.fn(),
  readEnvironmentApiForConnection: vi.fn(),
  __setEnvironmentApiOverrideForTests: vi.fn(),
  __resetEnvironmentApiOverridesForTests: vi.fn(),
  readEnvironmentApi: () => ({ attachments: connection }),
}));
import { MessageAttachments } from "./MessageAttachments";
import { clearHostedImageSources, loadHostedImage } from "./hostedImageSource";
import { useStore } from "../../store";
import { pdfFixture } from "./pdfTestFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  readChunk.mockReset();
  connection.readChunk = (input: unknown) => readChunk(input);
  clearHostedImageSources();
});

function waveFixture() {
  const bytes = new Uint8Array(16044);
  const view = new DataView(bytes.buffer);
  for (const [offset, value] of [
    [0, "RIFF"],
    [8, "WAVE"],
    [12, "fmt "],
    [36, "data"],
  ] as const)
    bytes.set(new TextEncoder().encode(value), offset);
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, 16000, true);
  return { size: bytes.length, dataBase64: btoa(String.fromCharCode(...bytes)) };
}

it("loads a hosted attachment on demand over RPC and releases the blob on unmount", async () => {
  const wave = waveFixture();
  readChunk.mockResolvedValue({ offset: 0, totalBytes: wave.size, dataBase64: wave.dataBase64 });
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const screen = await render(
    <MessageAttachments
      environmentId={EnvironmentId.make("env")}
      threadId={ThreadId.make("thread")}
      messageId={MessageId.make("message")}
      onImageExpand={() => undefined}
      attachments={[
        {
          type: "file",
          id: "audio",
          name: "voice.wav",
          mimeType: "audio/wav",
          sizeBytes: wave.size,
        },
      ]}
    />,
  );
  expect(readChunk).not.toHaveBeenCalled();
  await page.getByRole("button", { name: /voice.wav/ }).click();
  await expect.element(page.getByRole("link", { name: "Download voice.wav" })).toBeInTheDocument();
  expect(readChunk).toHaveBeenCalledWith({
    threadId: "thread",
    messageId: "message",
    attachmentId: "audio",
    offset: 0,
  });
  const audio = document.querySelector("audio")!;
  expect(audio.controls).toBe(true);
  expect(audio.preload).toBe("none");
  expect(audio.autoplay).toBe(false);
  expect(audio.src).toMatch(/^blob:/);
  audio.muted = true;
  await audio.play();
  await vi.waitFor(() => expect(audio.currentTime).toBeGreaterThan(0));
  audio.pause();
  const source = audio.src;
  await screen.unmount();
  expect(revoke).toHaveBeenCalledWith(source);
});

it("never hands agent HTML or SVG a blob URL the browser would run in the app's origin", async () => {
  const html = "<script>window.__attachmentExecuted = true</script><h1>Report</h1>";
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><script>window.__attachmentExecuted = true</script><rect width="40" height="20" fill="teal"/></svg>';
  readChunk.mockImplementation(async ({ attachmentId }: { attachmentId: string }) => {
    const source = attachmentId === "page" ? html : svg;
    return { offset: 0, totalBytes: source.length, dataBase64: btoa(source) };
  });
  const create = vi.spyOn(URL, "createObjectURL");
  const screen = await render(
    <MessageAttachments
      environmentId={EnvironmentId.make("env")}
      threadId={ThreadId.make("thread")}
      messageId={MessageId.make("message")}
      onImageExpand={() => undefined}
      attachments={[
        {
          type: "file",
          id: "page",
          name: "report.html",
          mimeType: "text/html",
          sizeBytes: html.length,
        },
        {
          type: "file",
          id: "vector",
          name: "logo.svg",
          mimeType: "image/svg+xml",
          sizeBytes: svg.length,
        },
        {
          type: "image",
          id: "picture",
          name: "chart.svg",
          mimeType: "image/svg+xml",
          sizeBytes: svg.length,
        },
      ]}
    />,
  );
  await page.getByRole("button", { name: /report.html/ }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: /logo.svg/ }).click();
  // An image loads by itself: small, it is its own preview.

  // The page and the vector file are opaque downloads...
  await expect.element(page.getByRole("link", { name: "Download logo.svg" })).toBeVisible();
  const blobs = create.mock.calls.map(([blob]) => blob as Blob);
  expect(blobs.map((blob) => blob.type)).toEqual([
    "application/octet-stream",
    "application/octet-stream",
  ]);
  for (const name of ["report.html", "logo.svg"]) {
    const links = document.querySelectorAll<HTMLAnchorElement>(`a[download="${name}"]`);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link.href).toMatch(/^blob:/);
  }
  // ...and the SVG image displays from a data URL, whose origin is opaque.
  await expect.element(page.getByRole("img", { name: "chart.svg" })).toBeInTheDocument();
  const image = page.getByRole("img", { name: "chart.svg" }).element() as HTMLImageElement;
  expect(image.src).toMatch(/^data:image\/svg\+xml;base64,/);
  await vi.waitFor(() => expect(image.naturalWidth).toBe(40));
  expect(document.querySelector<HTMLAnchorElement>('a[download="chart.svg"]')!.href).toMatch(
    /^data:image\/svg\+xml;base64,/,
  );
  expect((window as { __attachmentExecuted?: boolean }).__attachmentExecuted).toBeUndefined();
  await screen.unmount();
});

it("offers retry when an attachment read fails", async () => {
  readChunk
    .mockRejectedValueOnce(new Error("Disconnected"))
    .mockResolvedValue({ offset: 0, totalBytes: 3, dataBase64: btoa("pdf") });
  const screen = await render(
    <MessageAttachments
      environmentId={EnvironmentId.make("env")}
      threadId={ThreadId.make("thread")}
      messageId={MessageId.make("message")}
      onImageExpand={() => undefined}
      attachments={[
        { type: "file", id: "pdf", name: "report.pdf", mimeType: "application/pdf", sizeBytes: 3 },
      ]}
    />,
  );
  await page.getByRole("button", { name: /report.pdf/ }).click();
  await expect.element(page.getByRole("status")).toMatchTextContent("Could not load file");
  await page.getByRole("button", { name: /report.pdf/ }).click();
  await expect
    .element(page.getByRole("link", { name: "Download report.pdf" }))
    .toHaveAttribute("download", "report.pdf");
  await screen.unmount();
});

it("keeps portrait and landscape user thumbnails proportional without stretching their frames", async () => {
  const dimensions = [
    [1600, 900],
    [900, 1600],
    // Wide, short screenshot: the frame must hug the capped image instead of
    // stretching to the row width.
    [1438, 210],
  ] as const;
  const attachments = dimensions.map(([width, height], index) => ({
    type: "image" as const,
    id: `shape-${index}`,
    name: `shape-${index}.svg`,
    mimeType: "image/svg+xml",
    sizeBytes: 100,
    width,
    height,
    previewUrl: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>`)}`,
  }));
  const expand = vi.fn();
  const screen = await render(
    <div style={{ width: 440 }}>
      <MessageAttachments variant="user" attachments={attachments} onImageExpand={expand} />
    </div>,
  );
  for (const [index, [width, height]] of dimensions.entries()) {
    const image = page
      .getByRole("img", { name: `shape-${index}.svg` })
      .element() as HTMLImageElement;
    await vi.waitFor(() => expect(image.naturalWidth).toBe(width));
    const rect = image.getBoundingClientRect();
    expect(rect.width / rect.height).toBeCloseTo(width / height, 2);
    expect(rect.height).toBeLessThanOrEqual(260);
    expect(rect.width).toBeLessThanOrEqual(360);
    expect(image.closest("button")!.getBoundingClientRect().height).toBeCloseTo(rect.height, 0);
    const frame = image.closest(".rounded-lg")!.getBoundingClientRect();
    expect(frame.width - rect.width).toBeLessThanOrEqual(2);
  }
  await page.getByRole("button", { name: "Preview shape-1.svg" }).click();
  expect(expand).toHaveBeenCalledOnce();
  await screen.unmount();
});

it("renders an RPC PDF inside the app, paginates, zooms, and reopens without rereading", async () => {
  const pdf = pdfFixture();
  readChunk.mockResolvedValue({ offset: 0, totalBytes: pdf.length, dataBase64: btoa(pdf) });
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const screen = await render(
    <MessageAttachments
      environmentId={EnvironmentId.make("env")}
      threadId={ThreadId.make("thread")}
      messageId={MessageId.make("message")}
      onImageExpand={() => undefined}
      attachments={[
        {
          type: "file",
          id: "pdf",
          name: "report.pdf",
          mimeType: "application/octet-stream",
          sizeBytes: pdf.length,
        },
      ]}
    />,
  );
  expect(readChunk).not.toHaveBeenCalled();
  await page.getByRole("button", { name: /report.pdf/ }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await expect.element(page.getByRole("img", { name: "report.pdf, page 1" })).toBeVisible();
  const canvas = page
    .getByRole("img", { name: "report.pdf, page 1" })
    .element() as HTMLCanvasElement;
  // Verify actual raster output, not just an empty canvas/viewer shell.
  const pixel = canvas
    .getContext("2d")!
    .getImageData(Math.floor(canvas.width * 0.2), Math.floor(canvas.height * 0.85), 1, 1).data;
  expect([...pixel]).toEqual([255, 0, 0, 255]);
  await page.getByRole("button", { name: "Next page" }).click();
  await expect.element(page.getByRole("img", { name: "report.pdf, page 2" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Next page" })).toBeDisabled();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect
    .element(page.getByRole("button", { name: "Fit to width" }))
    .toMatchTextContent("125%");
  await expect.element(page.getByRole("img", { name: "report.pdf, page 2" })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Preview report.pdf" }).click();
  await expect.element(page.getByRole("img", { name: "report.pdf, page 1" })).toBeVisible();
  expect(readChunk).toHaveBeenCalledOnce();
  await screen.unmount();
  expect(revoke).toHaveBeenCalled();
});

it("previews a local composer file as escaped source and releases its URL on close", async () => {
  const { AttachmentPreviewButton } = await import("./AttachmentDocumentPreview");
  const source = "<script>window.__attachmentExecuted = true</script><h1>Hello</h1>";
  const file = new File([source], "example.html", { type: "text/html" });
  const create = vi.spyOn(URL, "createObjectURL");
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const screen = await render(
    <AttachmentPreviewButton
      attachment={{ name: file.name, mimeType: file.type, sizeBytes: file.size, file }}
    />,
  );
  expect(create).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Preview example.html" }).click();
  await expect.element(page.getByText(source, { exact: true })).toBeVisible();
  expect(document.querySelector("iframe")).toBeNull();
  expect(document.querySelector("pre script")).toBeNull();
  const url = create.mock.results[0]!.value;
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith(url));
  expect(readChunk).not.toHaveBeenCalled();
  await screen.unmount();
});

it("leaves unsupported documents downloadable without offering a broken preview", async () => {
  const screen = await render(
    <MessageAttachments
      onImageExpand={() => undefined}
      attachments={[
        {
          type: "file",
          id: "zip",
          name: "archive.zip",
          mimeType: "application/zip",
          sizeBytes: 10,
          previewUrl: "blob:archive",
        },
      ]}
    />,
  );
  await expect.element(page.getByRole("link", { name: "Download archive.zip" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview archive.zip" }))
    .not.toBeInTheDocument();
  await screen.unmount();
});

it("loads PDF fonts, character maps, and image decoders from bundled assets", async () => {
  const { PdfAttachmentBinaryDataFactory } = await import("./pdfAttachmentAssets");
  const factory = new PdfAttachmentBinaryDataFactory();
  for (const [kind, filename] of [
    ["cMapUrl", "Adobe-Japan1-UCS2.bcmap"],
    ["standardFontDataUrl", "LiberationSans-Regular.ttf"],
    ["wasmUrl", "openjpeg.wasm"],
  ]) {
    const bytes = await factory.fetch({ kind: kind!, filename: filename! });
    expect(bytes.length).toBeGreaterThan(100);
  }
});

it("rejects corrupt PDFs with a download fallback", async () => {
  const { AttachmentPreviewButton } = await import("./AttachmentDocumentPreview");
  const file = new File(["not a pdf"], "broken.pdf", { type: "application/pdf" });
  const screen = await render(
    <AttachmentPreviewButton
      attachment={{ name: file.name, mimeType: file.type, sizeBytes: file.size, file }}
    />,
  );
  await page.getByRole("button", { name: "Preview broken.pdf" }).click();
  await expect.element(page.getByRole("status")).toMatchTextContent("Could not preview this PDF");
  await expect.element(page.getByRole("link", { name: "Download broken.pdf" })).toBeVisible();
  await screen.unmount();
});

it("bounds text previews before fetching and rejects mislabeled binary content", async () => {
  const { AttachmentPreviewButton } = await import("./AttachmentDocumentPreview");
  const file = new File([new Uint8Array([0, 1, 2])], "binary.txt", { type: "text/plain" });
  const screen = await render(
    <AttachmentPreviewButton
      attachment={{ name: file.name, mimeType: file.type, sizeBytes: file.size, file }}
    />,
  );
  await page.getByRole("button", { name: "Preview binary.txt" }).click();
  await expect
    .element(page.getByRole("status"))
    .toMatchTextContent("cannot be previewed as UTF-8 text");
  await screen.unmount();
  const fetchSpy = vi.spyOn(window, "fetch");
  const large = await render(
    <AttachmentPreviewButton
      attachment={{
        name: "large.txt",
        mimeType: "text/plain",
        sizeBytes: 1024 * 1024,
        previewUrl: "blob:must-not-fetch",
      }}
    />,
  );
  await page.getByRole("button", { name: "Preview large.txt" }).click();
  await expect
    .element(page.getByRole("status"))
    .toMatchTextContent("Text previews are limited to 512 KB");
  expect(fetchSpy).not.toHaveBeenCalled();
  await large.unmount();
});

it("opens a Markdown card inside Ryco with rendered content and a separate download", async () => {
  const source =
    "# Preview report\n\n**Summary**\n\n| Task | State |\n| --- | --- |\n| Preview | Ready |\n\n<script>window.__attachmentExecuted = true</script>\n\n[Local](file:///tmp/report.md)\n\n![Remote](https://example.invalid/tracking.png)";
  const src = URL.createObjectURL(new Blob([source], { type: "text/markdown" }));
  const screen = await render(
    <MessageAttachments
      onImageExpand={() => undefined}
      attachments={[
        {
          type: "file",
          id: "markdown",
          name: "report.md",
          mimeType: "text/markdown",
          sizeBytes: source.length,
          previewUrl: src,
        },
      ]}
    />,
  );
  await page.getByRole("button", { name: "Preview report.md" }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Preview report" })).toBeVisible();
  await expect.element(page.getByRole("table")).toBeVisible();
  expect(document.querySelector('[role="dialog"] strong')?.textContent).toBe("Summary");
  expect(document.querySelector('[role="dialog"] script')).toBeNull();
  expect(document.querySelector('[role="dialog"] img')).toBeNull();
  expect(document.querySelector('[role="dialog"] a[href^="file:"]')).toBeNull();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect
    .element(page.getByRole("link", { name: "Download report.md" }))
    .toHaveAttribute("download", "report.md");
  await page.getByRole("button", { name: "Preview report.md" }).click();
  await expect.element(page.getByRole("heading", { name: "Preview report" })).toBeVisible();
  await screen.unmount();
  URL.revokeObjectURL(src);
});

it("loads an RPC Markdown attachment and opens its rendered preview with one click", async () => {
  const source = "# Persistent report\n\nAvailable after reconnect.";
  readChunk.mockResolvedValue({ offset: 0, totalBytes: source.length, dataBase64: btoa(source) });
  const screen = await render(
    <MessageAttachments
      environmentId={EnvironmentId.make("env")}
      threadId={ThreadId.make("thread")}
      messageId={MessageId.make("message")}
      onImageExpand={() => undefined}
      attachments={[
        {
          type: "file",
          id: "markdown",
          name: "persistent.md",
          mimeType: "text/plain",
          sizeBytes: source.length,
        },
      ]}
    />,
  );
  expect(readChunk).not.toHaveBeenCalled();
  await page.getByRole("button", { name: /persistent.md/ }).click();
  await expect.element(page.getByRole("heading", { name: "Persistent report" })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Preview persistent.md" }).click();
  await expect.element(page.getByRole("heading", { name: "Persistent report" })).toBeVisible();
  expect(readChunk).toHaveBeenCalledOnce();
  await screen.unmount();
});

it("shows a page handed over on a user message as its card, not the page itself", async () => {
  const screen = await render(
    <MessageAttachments
      environmentId={EnvironmentId.make("env")}
      threadId={ThreadId.make("thread")}
      messageId={MessageId.make("delegated")}
      onImageExpand={() => undefined}
      variant="user"
      attachments={[
        {
          type: "file",
          id: "thread-copy-html",
          name: "Pricing mockup.html",
          mimeType: "text/html",
          sizeBytes: 2048,
          htmlRender: { title: "Pricing mockup", height: 400 },
          handoff: { threadId: ThreadId.make("parent"), messageId: MessageId.make("source") },
        },
      ]}
    />,
  );
  await expect.element(page.getByRole("button", { name: "Open Pricing mockup" })).toBeVisible();
  expect(document.querySelector("[data-html-render-frame]")).toBeNull();
  expect(readChunk).not.toHaveBeenCalled();
  await screen.unmount();
});

/** A PNG of `width` x `height`, drawn on a canvas. */
async function pngFixture(width: number, height: number, fill: string) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d")!;
  context.fillStyle = fill;
  context.fillRect(0, 0, width, height);
  const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
  return { bytes, dataBase64: btoa(String.fromCharCode(...bytes)) };
}

/** A node that makes previews: `preview` answers a read asking for one, `original` the rest. */
function serveImage(
  original: { bytes: Uint8Array; dataBase64: string },
  preview?: typeof original,
) {
  readChunk.mockImplementation(async (input: { offset: number; preview?: number }) => {
    const served = input.preview !== undefined && preview ? preview : original;
    return {
      offset: input.offset,
      totalBytes: served.bytes.length,
      dataBase64: served.dataBase64,
      ...(input.preview !== undefined ? { preview: served === preview } : {}),
    };
  });
}

const hostedImageProps = {
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("message"),
};

it("shares an image read while a second view still needs it, and isolates replacement connections", async () => {
  const image = await pngFixture(16, 16, "teal");
  const reference = {
    ...hostedImageProps,
    attachmentId: "chart",
    sizeBytes: image.bytes.length,
    mimeType: "image/png",
  };
  const request = { original: false, previewSize: 1024 } as const;
  serveImage(image);
  const thread = new AbortController();
  const first = loadHostedImage(reference, request, thread.signal);
  const second = loadHostedImage(reference, request, new AbortController().signal);
  thread.abort();
  expect(readChunk).toHaveBeenCalledOnce();
  expect(await first).toBeUndefined();
  expect((await second)?.url).toMatch(/^blob:/);

  const other = { ...reference, attachmentId: "other" };
  const before = loadHostedImage(other, request, new AbortController().signal);
  connection.readChunk = (input: unknown) => readChunk(input);
  const after = loadHostedImage(other, request, new AbortController().signal);
  await expect(before).rejects.toThrow();
  expect((await after)?.url).toMatch(/^blob:/);
  expect(readChunk).toHaveBeenCalledTimes(3);
});

it("shows a hosted image's preview by itself and opens the original", async () => {
  const original = await pngFixture(64, 40, "teal");
  const preview = await pngFixture(32, 20, "orange");
  serveImage(original, preview);
  const onImageExpand = vi.fn();
  const attachment = {
    type: "image" as const,
    id: "shot",
    name: "shot.png",
    mimeType: "image/png",
    // As the thread knows it: the original's size, not the preview's.
    sizeBytes: original.bytes.length,
  };
  const screen = await render(
    <MessageAttachments
      {...hostedImageProps}
      onImageExpand={onImageExpand}
      attachments={[attachment]}
    />,
  );
  const image = page.getByRole("img", { name: "shot.png" });
  await expect.element(image).toBeInTheDocument();
  await vi.waitFor(() => expect((image.element() as HTMLImageElement).naturalWidth).toBe(32));
  expect(readChunk.mock.calls).toEqual([
    [{ threadId: "thread", messageId: "message", attachmentId: "shot", offset: 0, preview: 1024 }],
  ]);

  await page.getByRole("button", { name: "Preview shot.png" }).click();
  await vi.waitFor(() => expect(onImageExpand).toHaveBeenCalledOnce());
  expect(readChunk.mock.calls.at(-1)).toEqual([
    { threadId: "thread", messageId: "message", attachmentId: "shot", offset: 0 },
  ]);
  const expanded = onImageExpand.mock.calls[0]![0] as { images: Array<{ src: string }> };
  const opened = await fetch(expanded.images[0]!.src);
  expect(new Uint8Array(await opened.arrayBuffer())).toEqual(original.bytes);
  await screen.unmount();

  // Back to the thread: kept for the session, no read through the relay.
  readChunk.mockClear();
  const again = await render(
    <MessageAttachments
      {...hostedImageProps}
      onImageExpand={() => undefined}
      attachments={[attachment]}
    />,
  );
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeInTheDocument();
  expect(readChunk).not.toHaveBeenCalled();
  await again.unmount();

  // Signed out (the machine's state goes): gone.
  useStore.setState({ environmentStateById: {} });
  const afterSignOut = await render(
    <MessageAttachments
      {...hostedImageProps}
      onImageExpand={() => undefined}
      attachments={[attachment]}
    />,
  );
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeInTheDocument();
  expect(readChunk).toHaveBeenCalled();
  await afterSignOut.unmount();
});

it("leaves a large image behind a click on a node that makes no previews", async () => {
  const original = await pngFixture(16, 16, "teal");
  // An older node: it ignores `preview` and sends the original, 2 MB as the thread says.
  readChunk.mockImplementation(async (input: { offset: number }) => ({
    offset: input.offset,
    totalBytes: 2 * 1024 * 1024,
    dataBase64: original.dataBase64,
  }));
  const screen = await render(
    <MessageAttachments
      {...hostedImageProps}
      onImageExpand={() => undefined}
      attachments={[
        {
          type: "image",
          id: "big",
          name: "big.png",
          mimeType: "image/png",
          sizeBytes: 2 * 1024 * 1024,
        },
      ]}
    />,
  );
  await vi.waitFor(() => expect(readChunk).toHaveBeenCalledOnce());
  await expect
    .element(page.getByRole("button", { name: /big.png/ }))
    .toMatchTextContent("Open file");
  expect(page.getByRole("img", { name: "big.png" }).query()).toBeNull();
  await screen.unmount();
});

it("shows a direct image as its node's preview and downloads the original", async () => {
  const screen = await render(
    <MessageAttachments
      onImageExpand={() => undefined}
      attachments={[
        {
          type: "image",
          id: "shot",
          name: "shot.png",
          mimeType: "image/png",
          sizeBytes: 4_000_000,
          width: 2880,
          height: 1800,
          previewUrl: "http://node.test/attachments/shot",
        },
      ]}
    />,
  );
  const image = page.getByRole("img", { name: "shot.png" }).element() as HTMLImageElement;
  expect(image.getAttribute("src")).toBe("http://node.test/attachments/shot?preview=1024");
  expect(
    document.querySelector<HTMLAnchorElement>('a[download="shot.png"]')!.getAttribute("href"),
  ).toBe("http://node.test/attachments/shot?download=shot.png");
  await screen.unmount();
});
