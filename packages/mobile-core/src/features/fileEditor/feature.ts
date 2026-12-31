import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createPlaces } from "../files/places.ts";
import { fileEditorContract } from "./contract.ts";
import { editorSession, staleEditor, type EditorRef } from "./session.ts";

const keyOf = ({ environmentId, threadId, projectId, path, editorId }: EditorRef) =>
  JSON.stringify([environmentId, threadId, projectId, path, editorId]);

export function fileEditorFeature(core: PhoneCore): Feature {
  const places = createPlaces(core);
  const sessions = new Map<string, ReturnType<typeof editorSession>>();
  function held(ref: EditorRef) {
    const session = sessions.get(keyOf(ref));
    if (!session) throw staleEditor();
    return session;
  }
  return implementFeature(fileEditorContract, {
    topics: {
      page: (ref) => {
        const key = keyOf(ref);
        const session =
          sessions.get(key) ?? editorSession(core, places, ref, () => sessions.delete(key));
        return {
          read: session.read,
          subscribe: (notify) => {
            sessions.set(key, session);
            return session.subscribe(notify);
          },
        };
      },
    },
    commands: {
      edit: async (edit) => held(edit).edit(edit),
      save: (edit) => held(edit).save(edit),
      refresh: (ref) => held(ref).refresh(),
      reload: (edit) => held(edit).reload(edit),
    },
  });
}
