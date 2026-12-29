// The phone's source control reads (@ryco/mobile-core), bound to this app's connections.
import { createSourceControlReads } from "@ryco/mobile-core/features/sourceControl/sourceControlReads";

import { ensureEnvironmentApi } from "../connection/environmentApi";

export type * from "@ryco/mobile-core/features/sourceControl/sourceControlReads";
export {
  isLiveAnswer,
  REF_PAGE_SIZE,
} from "@ryco/mobile-core/features/sourceControl/sourceControlReads";

export const {
  vcsStatusQuery,
  sourceControlProviderMirror,
  localChangesMirror,
  vcsRefsQuery,
  vcsRefSearchQuery,
  sourceControlDiscoveryQuery,
  refreshCheckoutReads,
  resetForTests: resetSourceControlAtomsForTests,
} = createSourceControlReads({ ensureApi: (environmentId) => ensureEnvironmentApi(environmentId) });
