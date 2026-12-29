/**
 * desktopStaticProtocol - Serves the bundled web client under the desktop scheme.
 *
 * Free of Electron so the path rules are testable: `main.ts` registers the handler with
 * `protocol.handle` and passes `net.fetch`, which reads files (from the asar archive too)
 * and sets their content type.
 *
 * @module desktopStaticProtocol
 */
import * as FS from "node:fs";
import * as Path from "node:path";
import { pathToFileURL } from "node:url";

export type DesktopStaticResolution =
  | { readonly kind: "file"; readonly path: string }
  /** An asset (a path with an extension) that is not in the bundle. */
  | { readonly kind: "missing" };

type IsFile = (path: string) => Promise<boolean>;

async function isExistingFile(path: string): Promise<boolean> {
  try {
    return (await FS.promises.stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The bundled file a request is for. App routes, unreadable URLs and paths that try to
 * leave the static root get the app's `index.html`; only an absent asset is `missing`,
 * so a script or image request never receives an HTML document.
 */
export async function resolveDesktopStaticRequest(input: {
  readonly staticRoot: string;
  readonly requestUrl: string;
  readonly isFile?: IsFile;
}): Promise<DesktopStaticResolution> {
  const isFile = input.isFile ?? isExistingFile;
  const staticRoot = Path.resolve(input.staticRoot);
  const fallback = { kind: "file", path: Path.join(staticRoot, "index.html") } as const;

  let pathname: string;
  let decodedPath: string;
  try {
    pathname = new URL(input.requestUrl).pathname;
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return fallback;
  }

  const relativePath = Path.posix.normalize(decodedPath).replace(/^\/+/, "");
  if (relativePath.length === 0 || relativePath.includes("..")) return fallback;

  const requested = Path.resolve(Path.join(staticRoot, relativePath));
  const candidate =
    Path.extname(requested).length > 0 ? requested : Path.join(requested, "index.html");
  const isInRoot = candidate.startsWith(`${staticRoot}${Path.sep}`);
  if (isInRoot && (await isFile(candidate))) return { kind: "file", path: candidate };
  return Path.extname(pathname).length > 0 ? { kind: "missing" } : fallback;
}

/**
 * The `protocol.handle` handler. A missing asset is a failed request, not a 404 page: the
 * main window's `did-fail-load` fallback to the backend URL depends on that.
 */
export function createDesktopStaticProtocolHandler(input: {
  readonly staticRoot: string;
  readonly fetchFile: (
    fileUrl: string,
    init: { readonly headers: Record<string, string> },
  ) => Promise<Response>;
  readonly isFile?: IsFile;
}): (request: Pick<Request, "url" | "headers">) => Promise<Response> {
  const { staticRoot, fetchFile, isFile } = input;
  return async (request) => {
    const resolution = await resolveDesktopStaticRequest({
      staticRoot,
      requestUrl: request.url,
      ...(isFile ? { isFile } : {}),
    });
    if (resolution.kind === "missing") return Response.error();
    // The file loader answers a range request with the part asked for.
    const range = request.headers.get("range");
    try {
      return await fetchFile(pathToFileURL(resolution.path).href, {
        headers: range === null ? {} : { Range: range },
      });
    } catch {
      return Response.error();
    }
  };
}
