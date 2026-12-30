import { EnvironmentId, ThreadId } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  PRIVATE_THREAD_TITLE,
  SHARING_PRIVACY_OFF,
  createSharingPrivacy,
  isKeptNameHiddenWhileSharing,
  isSharingModeActive,
  isThreadHiddenWhileSharing,
  threadTitleReaderWhileSharing,
  threadTitleWhileSharing,
  undoNoticesWhileSharing,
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

  it("hides a name kept apart from its thread, also of a thread that is gone", () => {
    const sharing = createSharingPrivacy({ active: true, privateTags: [] });
    expect(isKeptNameHiddenWhileSharing(temporary, sharing)).toBe(true);
    expect(isKeptNameHiddenWhileSharing(undefined, sharing)).toBe(true);
    expect(isKeptNameHiddenWhileSharing(work, sharing)).toBe(false);
    expect(isKeptNameHiddenWhileSharing(temporary, SHARING_PRIVACY_OFF)).toBe(false);
    expect(isKeptNameHiddenWhileSharing(undefined, SHARING_PRIVACY_OFF)).toBe(false);
  });

  it("reads titles by id as they may show", () => {
    const threads = { work, temporary };
    const sharing = createSharingPrivacy({ active: true, privateTags: [] });
    const read = threadTitleReaderWhileSharing(threads, sharing);
    expect(["work", "temporary", "gone"].map(read)).toEqual([
      "Quarterly plan",
      PRIVATE_THREAD_TITLE,
      undefined,
    ]);
    expect(threadTitleReaderWhileSharing(threads, SHARING_PRIVACY_OFF)("temporary")).toBe(
      "Gift ideas",
    );
    expect(threadTitleReaderWhileSharing(undefined, sharing)("work")).toBeUndefined();
  });

  it("takes a hidden thread's name out of its undo notice", () => {
    const notice = (threadId: string, threadTitle: string) => ({
      target: { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make(threadId) },
      threadTitle,
    });
    const notices = [notice("work", "Quarterly plan"), notice("temporary", "Gift ideas")];
    const threads: Record<string, typeof work | typeof temporary> = { work, temporary };
    const readThread = ({ threadId }: { readonly threadId: string }) => threads[threadId];
    const sharing = createSharingPrivacy({ active: true, privateTags: [] });
    const shown = undoNoticesWhileSharing(notices, sharing, readThread);
    expect(shown.map(({ threadTitle }) => threadTitle)).toEqual(["Quarterly plan", undefined]);
    expect(undoNoticesWhileSharing(notices, SHARING_PRIVACY_OFF, readThread)).toBe(notices);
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
