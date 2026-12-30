import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, topic } from "../../bridge/define.ts";
import { LINK_ROUTE_NAMES } from "./model/links.ts";
import { MAIN_TAB_NAMES } from "./model/mainTabs.ts";

/** By the names of the link's path and query. */
const Parameters = Schema.Record(Schema.String, Schema.String);

const Target = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("tab"),
    tab: Schema.Literals(MAIN_TAB_NAMES).annotate({ identifier: "Tab" }),
    parameters: Parameters,
  }),
  Schema.Struct({
    kind: Schema.Literal("route"),
    /** A screen of `model/routeTable.ts`. The app turns it into a route of its own. */
    route: Schema.Literals(LINK_ROUTE_NAMES).annotate({ identifier: "RouteName" }),
    parameters: Parameters,
  }),
  Schema.Struct({ kind: Schema.Literal("pairing"), link: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("unknown") }),
]).annotate({ identifier: "Target" });

export const navigationContract = defineFeature("navigation", {
  topics: {
    /** Stable labels shared by these screens. Only sent again on a language change. */
    texts: topic({
      params: Empty,
      state: Schema.Struct({
        loading: Schema.String,
        startupFailed: Schema.String,
        incompatible: Schema.String,
        loadFailed: Schema.String,
        retry: Schema.String,
        retrying: Schema.String,
        linkFailed: Schema.String,
        notificationFailed: Schema.String,
        pairingFailed: Schema.String,
        unknownLink: Schema.String,
        placeholder: Schema.String,
        placeholderDetail: Schema.String,
        chatFailed: Schema.String,
        commandFailed: Schema.String,
        dismissHint: Schema.String,
        controls: Schema.Record(Schema.String, Schema.String),
        tabs: Schema.Record(Schema.String, Schema.String),
        routes: Schema.Record(Schema.String, Schema.String),
      }),
      lists: {},
    }),
  },
  commands: {
    /** Where a link leads. */
    resolveLink: command({
      payload: Schema.Struct({ url: Schema.String }),
      result: Schema.Struct({
        target: Target,
        /** What to do with it while the access gate is locked. */
        whileLocked: Schema.Literals(["wait", "open", "ignore"]).annotate({
          identifier: "LockedLinkPolicy",
        }),
      }),
    }),
  },
});
