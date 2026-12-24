import {
  CLAUDE_CACHE_REVIEW_TITLE,
  describeClaudeCacheReview,
} from "@ryco/mobile-core/features/composer/model/claudeCacheReview";
import { Alert, type AlertButton } from "react-native";
import type { ClaudeCacheReviewPresentation } from "@ryco/client-runtime/state/composer";

import { updatePreferences } from "../../state/preferencesStore";

export const mobileClaudeCacheReview: ClaudeCacheReviewPresentation = {
  review: (review) =>
    new Promise((resolve) => {
      const compactUnavailable = review.compactUnavailableReason;
      const continueButton: AlertButton = {
        text: "Continue with full context",
        onPress: () => resolve("continue"),
      };
      const cancelButton: AlertButton = {
        text: "Cancel",
        style: "cancel",
        onPress: () => resolve("cancel"),
      };
      const dontAskAgainButton: AlertButton = {
        text: "Don't ask again",
        onPress: () => {
          updatePreferences({ claudeResumeReview: false });
          resolve("continue");
        },
      };
      Alert.alert(
        CLAUDE_CACHE_REVIEW_TITLE,
        describeClaudeCacheReview(review),
        // iOS shows the cancel button last whatever its position here. Android shows
        // the first three buttons and gives the last of them its positive (rightmost,
        // or top when stacked) slot, so Cancel stays third: the permanent opt-out never
        // takes the slot Android users tap to confirm. With compaction on offer that
        // leaves "Don't ask again" out on Android; Settings → Defaults still has it.
        compactUnavailable === null
          ? [
              continueButton,
              { text: "Compact then send", onPress: () => resolve("compact") },
              cancelButton,
              dontAskAgainButton,
            ]
          : [continueButton, dontAskAgainButton, cancelButton],
        { cancelable: true, onDismiss: () => resolve("cancel") },
      );
    }),
};
