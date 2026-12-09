import { NavigationContext } from "@react-navigation/native";
import { use, useEffect, useState } from "react";

/**
 * Whether the screen this renders in is focused (a covered screen, a tab in the background, and
 * anything under a pushed screen are not); true outside any screen. Unlike `useIsFocused`, it
 * works in components that also render outside a navigator.
 */
export function useScreenFocused(): boolean {
  const navigation = use(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return;
    setFocused(navigation.isFocused());
    const offFocus = navigation.addListener("focus", () => setFocused(true));
    const offBlur = navigation.addListener("blur", () => setFocused(false));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);
  return navigation ? focused : true;
}
