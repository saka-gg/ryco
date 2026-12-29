import type { OfflineReview } from "@ryco/client-runtime/state/pull-request-review";
import { useMemo, useState } from "react";
import { FlatList, Modal, Pressable, View } from "react-native";

import { AppText as Text } from "../../components/AppText";
import { cn } from "../../lib/cn";
import {
  formatPullRequestDiffStat,
  readPatchFilesInOrder,
} from "@ryco/mobile-core/features/pullRequests/model/pullRequestDiffModel";

/** An isolated, text-only reader. No live queries, links, draft editors or actions. */
export function OfflinePatchReader({
  review,
  onClose,
}: {
  readonly review: OfflineReview;
  readonly onClose: () => void;
}) {
  const files = useMemo(() => readPatchFilesInOrder(review.patch), [review.patch]);
  const [index, select] = useState<number | null>(null);
  const selected = index === null ? null : files[index];
  const lines = useMemo(() => selected?.patch.split("\n") ?? [], [selected]);
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View className="flex-1 bg-screen">
        <View className="gap-1 border-b border-border-subtle px-4 pb-3 pt-4">
          <View className="flex-row items-center gap-2">
            {selected ? (
              <Pressable
                accessibilityRole="button"
                className="min-h-11 justify-center pr-2 active:opacity-60"
                onPress={() => select(null)}
              >
                <Text className="text-sm font-ryco-bold text-primary">Files</Text>
              </Pressable>
            ) : null}
            <Text className="flex-1 text-sm font-ryco-bold text-foreground-muted">
              Saved #{review.number} · Read only
            </Text>
            <Pressable
              accessibilityRole="button"
              className="min-h-11 justify-center px-1 active:opacity-60"
              onPress={onClose}
            >
              <Text className="text-base font-ryco-bold text-primary">Done</Text>
            </Pressable>
          </View>
          <Text className="text-base font-ryco-bold text-foreground" selectable numberOfLines={3}>
            {selected?.path ?? review.title}
          </Text>
          <Text className="text-xs text-foreground-muted" selectable>
            @{review.viewer} · {new Date(review.savedAt).toLocaleString()}
          </Text>
          <Text className="font-mono text-xs text-foreground-muted" selectable>
            {review.baseRefName} {review.baseSha.slice(0, 8)} → {review.headSha.slice(0, 8)}
          </Text>
        </View>
        {selected ? (
          <FlatList
            key={selected.path}
            contentContainerStyle={{ paddingBottom: 48 }}
            data={lines}
            keyExtractor={(_line, position) => String(position)}
            renderItem={({ item }) => (
              <Text
                selectable
                className={cn(
                  "px-3 font-mono text-xs leading-5 text-foreground",
                  item.startsWith("+") && "bg-success-bg",
                  item.startsWith("-") && "bg-danger",
                  item.startsWith("@@") && "bg-accent-bg",
                )}
              >
                {item || " "}
              </Text>
            )}
          />
        ) : (
          <FlatList
            key="files"
            data={files}
            contentContainerStyle={{ paddingBottom: 48 }}
            keyExtractor={(item, position) => position + "-" + item.path}
            renderItem={({ item, index: position }) => (
              <Pressable
                accessibilityRole="button"
                onPress={() => select(position)}
                className="min-h-12 flex-row items-center gap-3 border-b border-border-subtle px-4 py-3 active:bg-subtle"
              >
                <Text className="min-w-0 flex-1 font-mono text-sm text-foreground">
                  {item.path}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {item.binary
                    ? "Binary"
                    : formatPullRequestDiffStat(item.additions, item.deletions) || item.status}
                </Text>
              </Pressable>
            )}
          />
        )}
      </View>
    </Modal>
  );
}
