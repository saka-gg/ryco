import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { searchContract } from "./contract.ts";
import { createSearchScreen } from "./screen.ts";

export function searchFeature(core: PhoneCore): Feature {
  const screen = createSearchScreen(core);
  return implementFeature(searchContract, {
    topics: { screen: () => screen.source },
    commands: {
      ask: (asked) => {
        screen.ask(asked);
        return {};
      },
      setFocused: ({ focused }) => {
        screen.setFocused(focused);
        return {};
      },
      opened: ({ resultId }) => {
        screen.opened(resultId);
        return {};
      },
      refresh: () => {
        screen.refresh();
        return {};
      },
    },
  });
}
