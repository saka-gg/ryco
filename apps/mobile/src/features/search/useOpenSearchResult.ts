import type { SearchResult } from "@ryco/mobile-core/features/search/model/searchModel";
import { useNavigation } from "@react-navigation/native";

import { openThread } from "../../navigation/openThread";
import { markSnoozeWokeSeen } from "../../state/snoozeWokeSeen";

/** Goes where a result leads (`SearchResult.route`). */
export function useOpenSearchResult(): (result: SearchResult) => void {
  const navigation = useNavigation();
  return ({ key, route, wokeAt }) => {
    if (wokeAt) markSnoozeWokeSeen(key, wokeAt);
    switch (route.name) {
      case "Thread":
        return openThread(navigation, route.params);
      case "TaskDetail":
        return navigation.navigate(route.name, route.params);
      case "ProjectPullRequest":
        return navigation.navigate(route.name, route.params);
    }
  };
}
