# The Hub in the desktop app

One account manages every device, so the desktop app shows what the Hub's website does: its home at
`/`, and everything to manage in **Settings**, beside what it belongs to. The account's handle is at
the foot of the sidebar and opens Settings → Account; the button beside it opens Connected apps.

## For the user

- **Home** is the page at `/`: the devices with what runs there and the way this app reaches each,
  the threads worth continuing, and the connected apps. It is the website's home.
- **Settings → Account** has the username, the places the account is signed in, and signing this app
  in or out. Passkeys, password, two-factor, email and recovery codes stay on the website, one press
  away.
- **Settings → Connected apps** connects assistants and decides what each may do
  ([hub-apps.md](hub-apps.md)), with every device's own switch and limits below them.
- **Settings → Devices & connections** draws this computer and all others with a line to each: the
  way in use and its round trip. Choosing a device shows everything about it: its ways and their
  order, **Only through the Hub**, how it is protected, its settings, and removing it from the
  account. **Which way first** is the order for all of them, the local network first unless changed.
  Below are the devices linked to each other ([linked-nodes.md](linked-nodes.md)) and the settings
  that differ between them. A device paired without the account is on the same map.
- **Add a device**, from there, has every way to add one ([adding-devices.md](adding-devices.md)).
- **This computer → Access** has this computer's own connection to the Hub, its address, and whether
  the account's other devices may reach it over its local network.

![Every device, and how this computer reaches it](images/desktop-hub/connections.webp)

## How it works

Home and what the settings are made of are the website's. What differs between the two apps is behind
a few modules with a `.standard` sibling, chosen at build time (`apps/web/src/clientModeSeams.ts`):

| Module                    | Website                             | Desktop app                                     |
| ------------------------- | ----------------------------------- | ----------------------------------------------- |
| `hostedHub/hubAccount`    | the hosted session                  | the account desktop main publishes              |
| `hostedHub/hubAccountApi` | the Hub client, with the cookie     | `DesktopBridge.hubAccount`, answered by main    |
| `hostedHub/hubDirectory`  | the hosted directory and its demand | the directory over main, the workspace's scopes |
| `hostedHub/hubNavigation` | the Hub's own addresses             | `/`, and sections of settings                   |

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
- Home and each section are lazy chunks (`components/hostedHub/home/DesktopHome.tsx`,
  `components/settings/hub/`). None of the website's session, relay or encryption code is in them.
- A section says where it keeps its values (`packages/client-runtime/src/state/settings/settingsSections.ts`):
  `hub-app` is the account the desktop app holds. **Add a device** is a page inside its section
  (`within`), which the navigation marks instead of listing it.
