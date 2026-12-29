import { Alert } from "react-native";

import { readEnvironmentApi } from "../../connection/environmentApi";
import { shareFile } from "../../lib/shareFile";
import {
  acquireAttachmentFile,
  attachmentFileSegment,
  type AttachmentFileReference,
} from "./attachmentFiles";
import type { GalleryImage } from "./messageImageGallery";

/** Never rejects: a failure is told to the reader. A dismissed share sheet is not one. */
async function shareOrTell(
  what: "file" | "image",
  reference: AttachmentFileReference,
  localUri?: string,
): Promise<void> {
  const title = `Could not share the ${what}`;
  let uri = localUri;
  let release: (() => void) | undefined;
  try {
    if (uri === undefined) {
      const lease = acquireAttachmentFile({
        reference,
        currentTransport: () => readEnvironmentApi(reference.environmentId)?.attachments,
      });
      release = lease.release;
      uri = await lease.promise;
    }
  } catch {
    release?.();
    Alert.alert(title, "Ryco could not load it from the machine.");
    return;
  }
  try {
    await shareFile(uri, attachmentFileSegment(reference.name, "attachment"));
  } catch {
    Alert.alert(title, "The share sheet could not be opened.");
  } finally {
    release?.();
  }
}

/**
 * Hands an attachment to the system share sheet as a file, read over its
 * machine's own connection first if this run has not read it yet. Resolves
 * once the sheet has closed or the reader was told what went wrong.
 */
export function shareAttachment(reference: AttachmentFileReference): Promise<void> {
  return shareOrTell("file", reference);
}

/** `shareAttachment` for a gallery image, from its local copy when it has one. */
export function shareGalleryImage(image: GalleryImage): Promise<void> {
  return shareOrTell("image", image.reference, image.uri);
}
