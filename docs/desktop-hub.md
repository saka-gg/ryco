# The Hub in the desktop app

One account manages every device, so the desktop app has the Hub's own pages: **Home**, **Apps**,
**Connections** and **Account**. The account's handle is at the foot of the sidebar, with the
connected apps beside it. They show once the app is signed in to a Hub, which today is the macOS app
(its Hub session needs the hardware-backed key); elsewhere the app looks as it did.

## For the user

- **Home** is the page at `/`: the devices with what runs there and the way this app reaches each,
  the threads worth continuing, and the connected apps. It is the website's home.
- **Apps** connects assistants and decides what each may do ([hub-apps.md](hub-apps.md)).
- **Connections** draws this computer and the others with a line to each: the way in use and its
  round trip. **Which way first** is the order in which the ways are tried, the local network first
  unless changed, for all devices or for one; a device can also be reached **Only through the Hub**.
  Below are the links the devices hold to each other ([linked-nodes.md](linked-nodes.md)) and whether
  the account's other devices may reach this computer over its local network.
- **Account** has the username, the places the account is signed in, and signing this app out.
  Passkeys, password, two-factor, email and recovery codes stay on the website, one press away.

![How this computer reaches the others](images/desktop-hub/connections.webp)

## How it works

The pages are the website's. What differs between the two apps is behind a few modules with a
`.standard` sibling, chosen at build time (`apps/web/src/clientModeSeams.ts`):

| Module                    | Website                             | Desktop app                                        |
| ------------------------- | ----------------------------------- | -------------------------------------------------- |
| `hostedHub/hubAccount`    | the hosted session                  | the account desktop main publishes                 |
| `hostedHub/hubAccountApi` | the Hub client, with the cookie     | `DesktopBridge.hubAccount`, answered by main       |
| `hostedHub/hubDirectory`  | the hosted directory and its demand | the directory over main, the workspace's scopes    |
| `hostedHub/hubNavigation` | the Hub's own addresses             | `/` and `/hub/$page`                               |
| `…/shell/HubPageFrame`    | the Hub's bar                       | the page beside the sidebar, in the window's title |

- The session's key and token never leave main. `DesktopHubAccountCall`
  (`packages/contracts/src/desktopHubAccount.ts`) is the closed list of what the window may ask:
  devices, connected apps and everyday account settings. Main decodes each call and answers a failure
  by its code, never by what the Hub or the network said.
- This computer's threads live under its own server's id, not the Hub's. `appEnvironmentId` is the one
  place that translates.
- Main restores its session after the window is up, or not at all without a network. Until it has
  said so (`sessionKnown`), the app shows the handle and devices it last saw
  (`hostedHub/rememberedHubAccount.ts`): display only, forgotten on sign-out.
- The connection layer writes how each device is reached to `useNodeRoutesStore`
  (`@ryco/client-runtime/state/nodeRoutes`); the map and the cards only read it. Before a connection
  has said its way, the map says that it is connecting, never a guess.
  [environment-routes.md](environment-routes.md) describes the ways, their order and their security.
- Every page is one lazy chunk (`components/hostedHub/desktopHubPages.tsx`). None of the website's
  session, relay or encryption code is in it.
