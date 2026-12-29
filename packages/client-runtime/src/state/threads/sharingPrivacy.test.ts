import { describe, expect, it } from "vite-plus/test";

import {
  PRIVATE_THREAD_TITLE,
  SHARING_PRIVACY_OFF,
  createSharingPrivacy,
  isSharingModeActive,
  isThreadHiddenWhileSharing,
  threadTitleWhileSharing,
  visibleThreadsWhileSharing,
} from "./sharingPrivacy.ts";
import { setPrivateThreadTag } from "./privateThreadTags.ts";

const work = { id: "work", title: "Quarterly plan", tags: ["Work"] };
const personal = { id: "personal", title: "Doctor appointment", tags: ["home", "Personal"] };
const untagged = { id: "untagged", title: "Refactor" };
const temporary = {
  id: "temporary",
  title: "Gift ideas",
  temporary: {
    rule: { afterMinutes: 60, onClose: false, onSettle: false },
    since: "2026-10-02T10:00:00.000Z",
  },
};

describe("sharing privacy", () => {
  it("is on with the manual toggle or a reported capture", () => {
    expect(isSharingModeActive({ manual: false, captured: false })).toBe(false);
    expect(isSharingModeActive({ manual: true, captured: false })).toBe(true);
    expect(isSharingModeActive({ manual: false, captured: true })).toBe(true);
  });

  it("hides threads with a private tag, compared case-insensitively, only while sharing", () => {
    const sharing = createSharingPrivacy({ active: true, privateTags: ["personal"] });
    expect(isThreadHiddenWhileSharing(personal, sharing)).toBe(true);
    expect(isThreadHiddenWhileSharing(work, sharing)).toBe(false);
    expect(isThreadHiddenWhileSharing(untagged, sharing)).toBe(false);
    const notSharing = createSharingPrivacy({ active: false, privateTags: ["personal"] });
    expect(isThreadHiddenWhileSharing(personal, notSharing)).toBe(false);
    expect(notSharing).toBe(SHARING_PRIVACY_OFF);
  });

  it("filters lists and keeps the same array when nothing is hidden", () => {
    const threads = [work, personal, untagged];
    const sharing = createSharingPrivacy({ active: true, privateTags: ["PERSONAL"] });
    expect(visibleThreadsWhileSharing(threads, sharing)).toEqual([work, untagged]);
    const noPrivateTags = createSharingPrivacy({ active: true, privateTags: [] });
    expect(visibleThreadsWhileSharing(threads, noPrivateTags)).toBe(threads);
    const unrelated = createSharingPrivacy({ active: true, privateTags: ["secret"] });
    expect(visibleThreadsWhileSharing(threads, unrelated)).toBe(threads);
  });

  it("hides temporary chats too, without any private tag", () => {
    const sharing = createSharingPrivacy({ active: true, privateTags: [] });
    expect(visibleThreadsWhileSharing([work, temporary], sharing)).toEqual([work]);
    expect(threadTitleWhileSharing(temporary, sharing)).toBe(PRIVATE_THREAD_TITLE);
    expect(isThreadHiddenWhileSharing(temporary, SHARING_PRIVACY_OFF)).toBe(false);
  });

  it("masks a hidden thread's title", () => {
    const sharing = createSharingPrivacy({ active: true, privateTags: ["Personal"] });
    expect(threadTitleWhileSharing(personal, sharing)).toBe(PRIVATE_THREAD_TITLE);
    expect(threadTitleWhileSharing(work, sharing)).toBe("Quarterly plan");
  });

  it("marks and unmarks tags without case-insensitive duplicates", () => {
    expect(setPrivateThreadTag([], " Personal ", true)).toEqual(["Personal"]);
    const current = ["Personal"];
    expect(setPrivateThreadTag(current, "personal", true)).toBe(current);
    expect(setPrivateThreadTag(current, "PERSONAL", false)).toEqual([]);
    expect(setPrivateThreadTag(current, "work", false)).toBe(current);
  });
});
