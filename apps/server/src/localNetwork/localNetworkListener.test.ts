import * as Http from "node:http";
import * as Https from "node:https";
import type { AddressInfo, Socket } from "node:net";
import * as Tls from "node:tls";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { certificateSha256, createLocalNetworkCertificate } from "./localNetworkCertificate.ts";
import { createLocalNetworkListener } from "./localNetworkListener.ts";

const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const run of cleanups.splice(0).toReversed()) await run();
});

/** The node's app: says what it saw of a request, and echoes on its socket. */
async function startApp() {
  const server = Http.createServer((request, response) => {
    response.end(
      JSON.stringify({
        path: request.url,
        encrypted: (request.socket as Tls.TLSSocket).encrypted === true,
        peer: request.socket.remoteAddress,
      }),
    );
  });
  server.on("upgrade", (_request, socket) => {
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n",
    );
    socket.on("error", () => undefined);
    socket.pipe(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return server;
}

async function startListener(acceptsPeer: ((address: string) => boolean) | null = () => true) {
  const certificate = createLocalNetworkCertificate(Date.now());
  const listener = createLocalNetworkListener({
    server: await startApp(),
    certificate,
    port: null,
    ...(acceptsPeer === null ? {} : { acceptsPeer }),
  });
  cleanups.push(listener.close);
  await listener.sync(["127.0.0.1"]);
  return { listener, certificate, port: listener.port()! };
}

const get = (port: number, path: string) =>
  new Promise<{ status: number; body: string; fingerprint: string }>((resolve, reject) => {
    const request = Https.get(
      { host: "127.0.0.1", port, path, rejectUnauthorized: false, agent: false },
      (response) => {
        const raw = (response.socket as Tls.TLSSocket).getPeerCertificate().raw;
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (body += chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body,
            fingerprint: certificateSha256(
              `-----BEGIN CERTIFICATE-----\n${raw.toString("base64")}\n-----END CERTIFICATE-----`,
            ),
          }),
        );
      },
    );
    request.on("error", reject);
  });

describe("the local network certificate", () => {
  it("is one Node and OpenSSL read, signed by its own key, and different each time", async () => {
    const { X509Certificate, createPrivateKey } = await import("node:crypto");
    const certificate = createLocalNetworkCertificate(Date.parse("2026-12-27T00:00:00Z"));
    const parsed = new X509Certificate(certificate.certificatePem);
    expect(parsed.verify(parsed.publicKey)).toBe(true);
    expect(parsed.checkPrivateKey(createPrivateKey(certificate.privateKeyPem))).toBe(true);
    expect(parsed.subject).toBe("CN=Ryco");
    expect(new Date(parsed.validFrom).toISOString()).toBe("2026-12-25T00:00:00.000Z");
    expect(new Date(parsed.validTo).getUTCFullYear()).toBe(2046);
    const fingerprint = certificateSha256(certificate.certificatePem);
    expect(fingerprint).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(certificateSha256(createLocalNetworkCertificate(Date.now()).certificatePem)).not.toBe(
      fingerprint,
    );
  });
});

describe("the local network listener", () => {
  it("serves the node's own app over TLS 1.3 with its certificate, on what a device needs only", async () => {
    const { certificate, port } = await startListener();
    const answer = await get(port, "/.well-known/ryco/environment?x=1");
    expect(answer.status).toBe(200);
    expect(answer.fingerprint).toBe(certificateSha256(certificate.certificatePem));
    expect(JSON.parse(answer.body)).toEqual({
      path: "/.well-known/ryco/environment?x=1",
      encrypted: true,
      peer: "127.0.0.1",
    });
    for (const path of ["/", "/api/auth/pairing", "/api/node", "/ws/../api/auth/bootstrap"]) {
      expect((await get(port, path)).status, path).toBe(404);
    }
    await expect(
      new Promise((resolve, reject) => {
        const socket = Tls.connect({
          host: "127.0.0.1",
          port,
          rejectUnauthorized: false,
          maxVersion: "TLSv1.2",
        });
        socket.on("secureConnect", () => resolve("connected"));
        socket.on("error", reject);
      }),
    ).rejects.toThrow();
  });

  it("carries the app's socket, and ends it when the address closes", async () => {
    const { listener, port } = await startListener();
    const socket = await new Promise<Socket>((resolve, reject) => {
      Https.get({
        host: "127.0.0.1",
        port,
        path: "/ws?token=x",
        rejectUnauthorized: false,
        agent: false,
        headers: { Connection: "Upgrade", Upgrade: "echo" },
      })
        .on("upgrade", (_response, upgraded) => resolve(upgraded))
        .on("error", reject);
    });
    socket.on("error", () => undefined);
    const echoed = new Promise((resolve) => socket.once("data", (data) => resolve(String(data))));
    socket.write("hello");
    expect(await echoed).toBe("hello");
    const ended = new Promise((resolve) => socket.once("close", resolve));
    await listener.sync([]);
    await ended;
    expect(listener.addresses()).toEqual([]);
    await expect(get(port, "/.well-known/ryco/environment")).rejects.toThrow();
    // The same address comes back at the port devices know.
    await listener.sync(["127.0.0.1"]);
    expect(listener.port()).toBe(port);
  });

  it("drops a peer that is not on a private network before TLS", async () => {
    const { port } = await startListener(null);
    await expect(get(port, "/.well-known/ryco/environment")).rejects.toThrow();
  });

  it("moves to another port when its own is taken", async () => {
    const taken = Http.createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => taken.close(resolve)));
    const takenPort = (taken.address() as AddressInfo).port;
    const listener = createLocalNetworkListener({
      server: await startApp(),
      certificate: createLocalNetworkCertificate(Date.now()),
      port: takenPort,
      acceptsPeer: () => true,
    });
    cleanups.push(listener.close);
    await listener.sync(["127.0.0.1"]);
    expect(listener.port()).not.toBe(takenPort);
    expect((await get(listener.port()!, "/api/auth/session")).status).toBe(200);
  });
});
