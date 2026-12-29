import {
  GUIDE_SECTIONS,
  type GuideRevision,
  type GuideSection,
  type GuideStop,
} from "@ryco/client-runtime/state/pull-request-review";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import { useThemeColor } from "../../lib/useThemeColor";
import type { PullRequestPatchFile } from "@ryco/mobile-core/features/pullRequests/model/pullRequestDiffModel";
import {
  buildNativeReviewGuide,
  nativeGuideMatches,
  type NativeReviewGuide,
} from "./pullRequestGuideModel";
import { PullRequestDiffStats } from "./PullRequestPresentation";

const SECTIONS: Record<GuideSection, string> = {
  sensitive: "Review first",
  behavior: "Code and configuration",
  tests: "Tests",
  mechanical: "Docs, generated files and metadata",
};
const PAGE = 5;

/** Keep the Files header bounded even when a patch contains thousands of paths. */
export function PullRequestGuide(props: {
  readonly files: ReadonlyArray<PullRequestPatchFile>;
  readonly revision: GuideRevision | null;
  readonly expected: number | null;
  readonly patchStillCurrent: () => boolean;
  readonly onOpen: (stop: GuideStop) => void;
}) {
  const { files, revision, expected, patchStillCurrent, onOpen } = props;
  const [guide, setGuide] = useState<NativeReviewGuide | null>(null);
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<GuideSection | null>(null);
  const [offset, setOffset] = useState(0);
  const muted = useThemeColor("--color-icon-muted") as string;
  if (!files.length || (!guide && !revision)) return null;
  const outdated = !!guide && !!revision && !nativeGuideMatches(guide, revision, files);
  const build = () => {
    if (!revision || !patchStillCurrent()) return;
    const next = buildNativeReviewGuide(revision, files);
    setGuide(next);
    setSection(GUIDE_SECTIONS.find((name) => next.sections.has(name)) ?? null);
    setOffset(0);
    setOpen(true);
  };
  return (
    <View className="mx-4 rounded-2xl bg-card px-4">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => (guide ? setOpen(!open) : build())}
        className="min-h-12 flex-row items-center gap-2 py-2 active:opacity-70"
      >
        <Text className="flex-1 text-sm font-ryco-bold text-foreground">Review guide</Text>
        {outdated ? <Text className="text-xs text-warning">Outdated</Text> : null}
        <SymbolView name={open ? "chevron.down" : "chevron.right"} size={12} tintColor={muted} />
      </Pressable>
      {open && guide ? (
        <View className="pb-2">
          {!revision ? (
            <Text className="pb-2 text-xs text-foreground-muted">
              Waiting for the current patch…
            </Text>
          ) : outdated ? (
            <View>
              <Text className="text-xs text-foreground-muted">
                The comparison changed. Rebuild the guide to use the new lines.
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={build}
                className="min-h-11 justify-center active:opacity-60"
              >
                <Text className="text-sm font-ryco-medium text-primary">Rebuild guide</Text>
              </Pressable>
            </View>
          ) : (
            <>
              <Text className="font-mono text-2xs text-foreground-tertiary" numberOfLines={1}>
                {revision.base?.slice(0, 8) ?? revision.target ?? "…"} → {revision.head.slice(0, 8)}
                {revision.commit ? " · Commit " + revision.commit.slice(0, 8) : null}
              </Text>
              <Text className="pb-2 pt-1 text-xs text-foreground-muted">
                {expected !== null && expected > files.length
                  ? `Showing ${files.length} of ${expected} files. `
                  : ""}
                Grouped by file name. Choose a file to see its first visible change.
              </Text>
              {GUIDE_SECTIONS.map((name) => {
                const stops = guide.sections.get(name);
                if (!stops) return null;
                const selected = section === name;
                const end = Math.min(offset + PAGE, stops.length);
                return (
                  <View key={name}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: selected }}
                      onPress={() => {
                        setSection(selected ? null : name);
                        setOffset(0);
                      }}
                      className="min-h-11 flex-row items-center gap-2 border-t border-border-subtle py-2 active:opacity-60"
                    >
                      <SymbolView
                        name={selected ? "chevron.down" : "chevron.right"}
                        size={11}
                        tintColor={muted}
                      />
                      <Text className="flex-1 text-sm font-ryco-medium text-foreground">
                        {SECTIONS[name]}
                      </Text>
                      <Text className="text-xs text-foreground-muted">{stops.length}</Text>
                    </Pressable>
                    {selected ? (
                      <>
                        {stops.slice(offset, end).map((stop) => (
                          <Pressable
                            key={stop.path}
                            accessibilityRole="button"
                            onPress={() => {
                              if (patchStillCurrent()) onOpen(stop);
                            }}
                            className="min-h-12 flex-row items-center gap-2 py-1.5 pl-4 active:opacity-60"
                          >
                            <View className="min-w-0 flex-1">
                              <Text
                                className="font-mono text-xs text-foreground"
                                numberOfLines={1}
                                ellipsizeMode="head"
                              >
                                {stop.path}
                              </Text>
                              {stop.line !== undefined ? (
                                <Text className="text-2xs text-foreground-muted">
                                  {stop.side === "left" ? "Old" : "New"} line {stop.line}
                                </Text>
                              ) : null}
                            </View>
                            <PullRequestDiffStats
                              additions={stop.additions}
                              deletions={stop.deletions}
                            />
                          </Pressable>
                        ))}
                        {stops.length > PAGE ? (
                          <View className="flex-row items-center justify-between pl-4">
                            <Pressable
                              accessibilityRole="button"
                              disabled={!offset}
                              onPress={() => setOffset(offset - PAGE)}
                              className="min-h-11 justify-center disabled:opacity-40 active:opacity-60"
                            >
                              <Text className="text-xs text-primary">Previous</Text>
                            </Pressable>
                            <Text className="text-2xs text-foreground-muted">
                              {offset + 1}–{end} of {stops.length}
                            </Text>
                            <Pressable
                              accessibilityRole="button"
                              disabled={end === stops.length}
                              onPress={() => setOffset(end)}
                              className="min-h-11 justify-center disabled:opacity-40 active:opacity-60"
                            >
                              <Text className="text-xs text-primary">Next</Text>
                            </Pressable>
                          </View>
                        ) : null}
                      </>
                    ) : null}
                  </View>
                );
              })}
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}
