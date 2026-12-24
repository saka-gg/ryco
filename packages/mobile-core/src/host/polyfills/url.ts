import { URL as ParsedUrl, URLSearchParams } from "whatwg-url-minimum";

import type { NativeHost } from "../native.ts";

// A port of jsdom's whatwg-url without its Unicode tables: everything but
// internationalized host names follows the standard. Those are converted to
// their ASCII form by the host first, which has the tables already.
const AUTHORITY = /^([\t\n\r ]*[a-z][a-z0-9+.-]*:[/\\]{2}(?:[^/\\?#]*@)?)([^/\\?#:]+)/iu;
const hasNonAscii = (value: string) => {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) > 0x7f) return true;
  }
  return false;
};

export function createUrlClasses(host: Pick<NativeHost, "domainToAscii">) {
  const withAsciiHost = (value: unknown): string => {
    const text = String(value);
    if (!hasNonAscii(text)) return text;
    return text.replace(AUTHORITY, (matched, before: string, name: string) => {
      if (!hasNonAscii(name)) return matched;
      const ascii = host.domainToAscii(name);
      if (ascii === null) throw new TypeError(`Invalid URL: ${text}`);
      return before + ascii;
    });
  };

  class HostUrl extends ParsedUrl {
    constructor(url: unknown, base?: unknown) {
      super(withAsciiHost(url), base === undefined ? undefined : withAsciiHost(base));
    }

    static override canParse(url: unknown, base?: unknown): boolean {
      return HostUrl.parse(url, base) !== null;
    }

    static override parse(url: unknown, base?: unknown): HostUrl | null {
      try {
        return new HostUrl(url, base);
      } catch {
        return null;
      }
    }
  }
  return { URL: HostUrl, URLSearchParams };
}
