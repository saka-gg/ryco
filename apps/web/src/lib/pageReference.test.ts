import { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";
import {
  createPageCitation,
  createQuoteCitation,
  formatQuoteCitationHref,
  pageCitationTitle,
  parseQuoteCitationHref,
} from "@ryco/shared/quoteCitations";
import { describe, expect, it } from "vite-plus/test";

import { splitPageReferences } from "./pageReference";

const source = {
  environmentId: EnvironmentId.make("environment-local"),
  threadId: ThreadId.make("thread"),
};
const messageId = MessageId.make("message");
const page = (number: number, title: string) => ({
  number,
  citation: createPageCitation({ source, messageId, title }),
});
const quote = {
  number: 2,
  citation: createQuoteCitation({
    source,
    messageId,
    selector: { exact: "Release notes", prefix: "", suffix: "", start: 0, end: 13 },
  }),
};

describe("page citations", () => {
  it("survive their link, and are told apart from quoted text", () => {
    const { citation } = page(1, "Release notes");
    const parsed = parseQuoteCitationHref(formatQuoteCitationHref(citation));
    expect(parsed && pageCitationTitle(parsed)).toBe("Release notes");
    expect(pageCitationTitle(quote.citation)).toBeNull();
  });
});

describe("splitPageReferences", () => {
  it("takes the pages off both ends of a message", () => {
    const pages = [page(1, "Release notes"), page(3, "Roadmap")];
    expect(splitPageReferences("[Quote 1] Make the cover smaller. [Quote 3]", pages)).toEqual({
      about: ["Release notes", "Roadmap"],
      text: "Make the cover smaller.",
      quotes: [],
    });
  });

  it("leaves a page within a sentence, and quoted text, where they stand", () => {
    const quotes = [page(1, "Release notes"), quote];
    const text = "[Quote 2] belongs into [Quote 1], not here";
    expect(splitPageReferences(text, quotes)).toEqual({ about: [], text, quotes });
  });

  it("keeps the page in a message that says nothing else", () => {
    const quotes = [page(1, "Release notes")];
    expect(splitPageReferences("[Quote 1]", quotes)).toEqual({
      about: [],
      text: "[Quote 1]",
      quotes,
    });
  });
});
