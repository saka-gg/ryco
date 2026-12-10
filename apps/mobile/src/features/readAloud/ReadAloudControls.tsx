import { memo, useState } from "react";
import { ActivityIndicator, Pressable, type ColorValue } from "react-native";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text } from "../../components/AppText";
import {
  pauseReadAloud,
  resumeReadAloud,
  toggleReadAloud,
  useReadAloudBlockedByDictation,
  useReadAloudStatus,
} from "./readAloud";

/**
 * A reply's read-aloud control, in its footer: "Read aloud", which turns into "Stop" while the
 * reply is read, with pause and resume beside it. Starting another reply stops this one. The
 * caller shows it only where read aloud is supported (`readAloudSupported`).
 */
export const ReadAloudControls = memo(function ReadAloudControls(props: {
  /** `readAloudMessageKey` of the reply. */
  readonly readAloudKey: string;
  readonly markdown: string;
  /** Loads the whole reply first, when the message holds only its head. */
  readonly readText?: (() => Promise<string>) | undefined;
  readonly tintColor: ColorValue;
}) {
  const status = useReadAloudStatus(props.readAloudKey);
  const dictating = useReadAloudBlockedByDictation();
  const [loading, setLoading] = useState(false);
  const reading = status !== "idle";

  const toggle = () => {
    if (reading || !props.readText) {
      toggleReadAloud(props.readAloudKey, props.markdown);
      return;
    }
    setLoading(true);
    // A failed read speaks the head the message shows.
    void props
      .readText()
      .then(
        (text) => toggleReadAloud(props.readAloudKey, text),
        () => toggleReadAloud(props.readAloudKey, props.markdown),
      )
      .finally(() => setLoading(false));
  };

  const label = reading ? "Stop reading" : "Read aloud";
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: (dictating && !reading) || loading }}
        disabled={(dictating && !reading) || loading}
        hitSlop={8}
        onPress={toggle}
        className={`h-7 flex-row items-center gap-1 rounded-full px-2 active:bg-subtle ${
          dictating && !reading ? "opacity-40" : ""
        }`}
      >
        {loading ? (
          <ActivityIndicator size="small" color={props.tintColor} />
        ) : (
          <SymbolView
            name={reading ? "stop.fill" : "speaker.wave.2"}
            size={12}
            tintColor={props.tintColor}
            type="monochrome"
          />
        )}
        <Text className="text-2xs font-ryco-medium text-foreground-tertiary">
          {reading ? "Stop" : "Read aloud"}
        </Text>
      </Pressable>
      {reading ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={status === "paused" ? "Resume reading" : "Pause reading"}
          hitSlop={8}
          onPress={status === "paused" ? resumeReadAloud : pauseReadAloud}
          className="h-7 w-7 items-center justify-center rounded-full active:bg-subtle"
        >
          <SymbolView
            name={status === "paused" ? "play.fill" : "pause.fill"}
            size={12}
            tintColor={props.tintColor}
            type="monochrome"
          />
        </Pressable>
      ) : null}
    </>
  );
});
