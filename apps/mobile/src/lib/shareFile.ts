import { Directory, File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { Platform, Share } from "react-native";

import { decodeBase64Bytes } from "./base64";

/** The cache folder holding the copy of an image that has no file of its own yet. */
const SHARE_DIRECTORY = "shared-files";

/** Android shares files only; an image still being sent can be a `data:` URI. */
function localFileUri(uri: string, name: string): string {
  const inline = /^data:[^,]*;base64,/.exec(uri);
  if (inline === null) return uri;
  const directory = new Directory(Paths.cache, SHARE_DIRECTORY);
  // The app that took the last copy may read it after the sheet closed, so it goes only now.
  if (directory.exists) directory.delete();
  directory.create({ intermediates: true, idempotent: true });
  const file = new File(directory, name);
  file.write(decodeBase64Bytes(uri.slice(inline[0].length)));
  return file.uri;
}

/**
 * Opens the system share sheet on a local file. React Native's own sheet carries a file only on
 * iOS (Android's ignores `url`), so Android goes through expo-sharing, which passes the file
 * itself and its type. `name` names the copy of a `data:` URI there. A dismissed sheet resolves;
 * a sheet that could not open rejects.
 */
export async function shareFile(uri: string, name: string): Promise<void> {
  if (Platform.OS === "ios") {
    await Share.share({ url: uri });
    return;
  }
  await shareAsync(localFileUri(uri, name));
}
