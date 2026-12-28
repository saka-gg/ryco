# The Hub in the desktop app

One account manages every device, so the desktop app shows what the Hub's website does: its home at
`/`, and everything to manage in **Settings**, beside what it belongs to. The account's handle is at
the foot of the sidebar and opens Settings → Account; the button beside it opens Connected apps.
Signing in works on a Mac and on a PC with Windows
([Which computers can sign in](#which-computers-can-sign-in)). Each computer that signs in is added to
the account and sees the others without anything else to set up.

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

An account's keys on a device are made there and stay in its security chip. A PC may have none that Ryco
can use; its person can then let Windows keep them.

| System  | Keys                                                                      | Helper                                |
| ------- | ------------------------------------------------------------------------- | ------------------------------------- |
| macOS   | Secure Enclave                                                            | `apps/desktop/native/macos`           |
| Windows | TPM 2.0, through Windows' Platform Crypto Provider                        | `apps/desktop/native/security-helper` |
|         | without one, if the person agrees: Windows' own key store                 | the same, with `--windows-store`      |
| Linux   | none yet: `/dev/tpmrm0` is closed to ordinary users on most distributions | —                                     |

- Ryco never takes other keys by itself. On a PC without a usable TPM (none, an old one, or one turned off
  in the firmware) **Sign in** first asks whether Windows may keep them, and says what that costs. The
  answer is `hubAccountKeysWithoutChip` in the desktop settings.
- Desktop main asks the helper once per launch (`hardware.check`, which makes no key) and reports the
  answer as `hostedIdentitySupported` and `hostedIdentityMissing` of the Hub launch configuration.
- What the app keeps on disk (the wrapped keys, the session token, the trusted devices) is encrypted by
  the system for the person's account: the keychain on macOS, Windows' data protection on a PC.
- A TPM forgets its keys when it is cleared, which some firmware updates do, or replaced with the
  mainboard. The helper tells that apart from a TPM that is busy (`key_lost`). The app then starts over as
  a new installation: signed out, and signing in once more makes new keys.
- **Signing out** ends the session at the Hub and forgets it here. Without an answer within five seconds
  the app is signed out all the same; what is left at the Hub is bound to this device's key and useless
  without it. Threads are never deleted by it: this computer's stay, and those of other devices are read
  again after the next sign-in.
- After sign-in in the browser, Windows starts Ryco with the `ryco://` address; the running app takes it
  over from that second start. The app registers the address for the person's account at each launch.
- A computer that was added with a code, or by another device, before its app signed in stays that node.
  The Hub does not turn it into a claimed one; its own backend says which node it is, and the app then
  treats it as this computer.

### Signing in is the whole setup

Signing in adds this computer to the account: Desktop main claims its backend's node with the session
it just got (`automaticNodeClaim.ts`). Nothing else has to be set up, and nothing is left to press when
it works. When it does not, the app says why and offers the one button that helps, on the account row,
on this computer's **Access** page and on the start page.

- A sign-in the person makes themselves also clears what stands in the way, once, and claims again:
  - the Hub answers that this computer **was removed** from the account (`node_removed`), or that
    **another computer holds its identity** (`environment_taken`, for example after Ryco's data was
    copied to a second computer): the backend forgets its Hub identity, as leaving the Hub does, and
    joins as a new computer. Threads and settings stay;
  - a code that still waits for approval is cancelled: signing in is the newer wish.
- A background resume at launch never does either. It only says what it found, so a computer someone
  removed does not come back by itself.
- A connection the person turned off is turned on by signing in. If the backend was started without it,
  Ryco restarts once, through the question it asks when agents are working, and the computer joins by
  itself after that.
- What main tells the window is one of a closed set of codes
  (`DesktopHostedIdentityState.computerProblem`), never an id or anything a Hub said:

  | Code                | What it means                                        | The button        |
  | ------------------- | ---------------------------------------------------- | ----------------- |
  | `unreachable`       | the Hub did not answer                               | Try again         |
  | `connection-off`    | this computer's connection to the Hub is turned off  | Add this computer |
  | `restart-needed`    | the connection is turned on, and Ryco has to restart | Restart Ryco      |
  | `key-store`         | this computer's key store does not open              | Try again         |
  | `removed`           | it was removed from the account                      | Add this computer |
  | `environment-taken` | another computer holds its identity                  | Try again         |
  | `other-setup`       | it is being added another way, or is on another Hub  | Try again         |
  | `refused`           | the Hub said no and gave no reason                   | Try again         |
  | `not-ready`         | its own part failed in a way none of the above names | Try again         |

  The same code is in the desktop log, on the line `native hosted identity status=ready computer=…`
  (`joined`, `waiting` for a computer that only waits for the sign-in, or the code).

- A computer that is in no account shows that on its **Security** tab in plain words, not as a failure.

### Without a security chip

Windows encrypts the keys for the person's Windows account, signs with them in a process of its own and
exports none of them (`src/windows_store.rs`). A chip protects them from a program that runs as that
person; Windows' key store does not reliably. So:

- The Hub records the device as one whose key backing is `unavailable`, and the account's device lists
  say **No security chip**. Nothing ever calls such a key hardware-backed.
- "Verified locally" ([relay-e2ee-local-introduction-protocol.md](relay-e2ee-local-introduction-protocol.md))
  stays refused. Its connections are account-trusted, or verified by comparing the safety number.
- The keys belong to an installation of their own, apart from the chip's: neither opens or replaces the
  other's.
- Signing out takes the app out of the account's devices at the Hub as well, which ends every sign-in of
  its key; the next sign-in puts it back. **Settings → Account → Without a security chip → Delete keys**
  signs out, deletes the keys and restarts Ryco. When the PC has a chip after all,
  the same row offers **Use the chip**.
- A device can be removed from the account on any other device at any time.
- The Hub has to know such devices. An older one refuses the enrollment: the app is signed in then, and
  its other devices stay unverified.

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
