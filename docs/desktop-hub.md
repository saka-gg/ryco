# The Hub in the desktop app

One account manages every device, so the desktop app has the Hub's own pages: **Home**, **Apps**,
**Connections** and **Account**. The account's handle is at the foot of the sidebar, with the
connected apps beside it. They show once the app is signed in to a Hub: on a Mac, or on a PC with
Windows and a TPM 2.0 ([Which computers can sign in](#which-computers-can-sign-in)). Elsewhere the app
looks as it did.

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

## Which computers can sign in

An account's keys on a device never leave its security chip, so there has to be one that Ryco can use.

| System  | Keys                                                                      | Helper                                |
| ------- | ------------------------------------------------------------------------- | ------------------------------------- |
| macOS   | Secure Enclave                                                            | `apps/desktop/native/macos`           |
| Windows | TPM 2.0, through Windows' Platform Crypto Provider                        | `apps/desktop/native/security-helper` |
| Linux   | none yet: `/dev/tpmrm0` is closed to ordinary users on most distributions | —                                     |

- There is no software key in place of a missing chip. A PC without a usable TPM (none, an old one, or
  one turned off in the firmware) says so in the settings. It can still be added to an account with a
  code; it then serves the account's other devices and does not see them itself.
- Desktop main asks the helper once per launch (`hardware.check`, which makes no key) and reports the
  answer as `hostedIdentitySupported` and `hostedIdentityMissing` of the Hub launch configuration.
- What the app keeps on disk (the wrapped keys, the session token, the trusted devices) is encrypted by
  the system for the person's account: the keychain on macOS, Windows' data protection on a PC.
- A TPM forgets its keys when it is cleared, which some firmware updates do, or replaced with the
  mainboard. The helper tells that apart from a TPM that is busy (`key_lost`). The app then starts over as
  a new installation: signed out, and signing in once more makes new keys.
- After sign-in in the browser, Windows starts Ryco with the `ryco://` address; the running app takes it
  over from that second start. The app registers the address for the person's account at each launch.
- A computer that was added with a code, or by another device, before its app signed in stays that node.
  The Hub does not turn it into a claimed one; its own backend says which node it is, and the app then
  treats it as this computer.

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
