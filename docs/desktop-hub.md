# The Hub in the desktop app

One account manages every device, so the desktop app shows what the Hub's website does: its home at
`/`, and everything to manage in **Settings**, beside what it belongs to. The account's handle is at
the foot of the sidebar and opens Settings → Account; the button beside it opens Connected apps.
Signing in takes a computer with a security chip for the account's keys, a Mac or a PC with Windows and
a TPM 2.0 ([Which computers can sign in](#which-computers-can-sign-in)).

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
  the account's other devices may reach it over its local network, on Windows with its firewall. That
  connection belongs to the computer, not to the sign-in: it stays while the app is signed out. While
  it reconnects, the row says why and offers **Retry now** and **Turn off**, which works at once
  ([hub-connector.md](hub-connector.md#turning-it-off-while-it-runs)).

![Every device, and how this computer reaches it](images/desktop-hub/connections.webp)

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
