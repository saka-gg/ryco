import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** The HTTP side of a machine that can be paired with; it has no socket, so a connect fails. */
export async function startFakeMachine(initial: {
  readonly environmentId: string;
  readonly label: string;
}) {
  const machine = {
    ...initial,
    /** The tokens it was given, in order. */
    tokens: [] as string[],
    requests: [] as string[],
    /** Refuses every token, as for one that was used or has expired. */
    refuses: false,
    /** Called before it says who it is. */
    beforeDescribe: async () => undefined as void,
  };
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    machine.requests.push(path);
    let body = "";
    request.on("data", (chunk) => (body += String(chunk)));
    request.on("end", async () => {
      const answer = (status: number, value: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(value));
      };
      if (path === "/.well-known/ryco/environment") {
        await machine.beforeDescribe();
        answer(200, {
          environmentId: machine.environmentId,
          label: machine.label,
          platform: { os: "darwin", arch: "arm64" },
        });
      } else if (path === "/api/auth/bootstrap/bearer") {
        machine.tokens.push((JSON.parse(body) as { credential: string }).credential);
        if (machine.refuses) answer(401, { error: "Invalid bootstrap credential." });
        else answer(200, { sessionToken: `bearer-${machine.environmentId}`, role: "owner" });
      } else answer(404, { error: "Not found." });
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return Object.assign(machine, {
    host,
    httpBaseUrl: `http://${host}/`,
    link: (token: string) => `http://${host}/pair#token=${token}`,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  });
}

export type FakeMachine = Awaited<ReturnType<typeof startFakeMachine>>;
