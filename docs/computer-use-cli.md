# Computer Use readiness for the standalone CLI

Run `ryco computer-use status` locally. Add `--json` for one JSON document. Exit code 0 means the
report completed, including when native control is unavailable. The command is new since the
[v0.1.70 release](https://github.com/saka-gg/ryco/releases/tag/v0.1.70).

The standalone npm CLI has **no native Computer Use bridge**. Desktop supplies the bridge to its
own backend at startup. Running both products on a machine gives the standalone node no access
to Desktop. A hosted or mobile session cannot activate this computer.

| Node runtime                                      | Desktop capability                                                                                                                | Standalone CLI     |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| macOS arm64                                       | Local [Computer Use beta](computer-use.md) with setup and consent                                                                 | Unavailable        |
| Windows x64 and arm64                             | Beta unavailable. Desktop can check whether its legacy helper responds. Native behavior remains unverified on both architectures. | Unavailable        |
| Other combinations, including macOS x64 and Linux | macOS beta unavailable                                                                                                            | Unsupported target |

The report uses `process.platform` and `process.arch`. A translated runtime can differ from the
physical CPU. Desktop entries describe the platform only. The command never searches for Desktop,
contacts a running node, requests permissions, launches a helper or captures anything. Browser
integrations are outside this check.

## Reading the result

`cli.target` is a proposed package target or `null`. `cli.companion` reports a local file check under
`<base-dir>/companions/computer-use/`. The base directory comes from `--base-dir`, then `RYCO_HOME`,
then `~/.ryco`. The check never creates this directory.

| Value          | Meaning                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------- |
| `unsupported`  | No target for this runtime. Skips file checks.                                                                 |
| `missing`      | The manifest or expected payload is absent. This is normal today.                                              |
| `incompatible` | Invalid layout or metadata, wrong product, target, version or protocol.                                        |
| `unreadable`   | The check could not read the metadata reliably.                                                                |
| `unverified`   | Metadata matches and a candidate file exists. Authenticity and compatibility of the executable remain unknown. |

`cli.nativeControl` stays `unavailable`. Signature and native permission fields stay `unverified`.
There are no standalone release pins or OS signature checks yet. A manifest cannot grant trust.
Desktop's grants, an installed SDK, a helper response and a successful status command provide no
evidence of CLI consent.

## Packaging proposal

The v0.1.70 assets include a macOS arm64 disk image and zip, Windows x64 and arm64 installers,
and Linux AppImages. None is a standalone CLI companion. The [Desktop packager](../scripts/build-desktop-artifact.ts)
stages native resources separately from the npm package. The Mac helper checks its containing
app's identity and path. Copying that helper out of Desktop would break its trust model.
Older Mac builds may run helpers under Ryco itself. Windows builds check the legacy helper's PE
architecture during packaging. That check says nothing about runtime permissions.

Reserve one active installation per home. The diagnostic reads at most 4096 bytes of
`manifest.json` plus one overflow byte. It expects `kind` equal to `ryco-cli-computer-use`,
`protocol` equal to integer 1 (a proposed, separate protocol), `version` exactly equal to the CLI
package version including prerelease suffixes, and one of the following targets. Paths are fixed
relative to the manifest. The CLI ignores any path or permission claims in it.

| Target         | Proposed installed payload                                    |
| -------------- | ------------------------------------------------------------- |
| `darwin-arm64` | `Ryco CLI Computer Use.app/Contents/MacOS/RycoCLIComputerUse` |
| `win32-x64`    | `ryco-cli-computer-use.exe` built for x64                     |
| `win32-arm64`  | `ryco-cli-computer-use.exe` built for arm64                   |

### Requirements before shipping native support

1. **Publish separately.** Build a first-party Mac app and two Windows packages in release CI.
   Include audited, pinned dependencies, provenance and licenses. Bind each target, exact version,
   protocol, minimum OS, expected signer and SHA-256 digest to signed release metadata verified
   against a key pinned in the CLI. Reject revoked releases, downgrades and mismatches.
2. **Keep installation explicit.** Let the local user review the source, version and publisher and
   choose to install or update. Keep downloads out of npm lifecycle scripts and diagnostics.
   Verify before atomic placement in a user-owned location and recheck the installed files before
   activation. Refuse replaced files, links and unexpected architectures. Never fall back to PATH,
   Desktop resources or an automatically fetched driver.
3. **Verify the OS identity.** On macOS require arm64 Mach-O, the pinned bundle and Team IDs,
   Developer ID signatures including nested code and [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).
   Reject ad hoc builds. On Windows check the PE machine type and verify Authenticode on the
   installer and inner executables using [WinVerifyTrust](https://learn.microsoft.com/en-us/windows/win32/api/wintrust/nf-wintrust-winverifytrust)
   with publisher pinning, timestamp and revocation checks. Fail closed if trust is unknown.
4. **Require attended activation.** A separate visible local approval must bind the exact user,
   interactive session, task, target and verified companion over authenticated local IPC.
   Check the protocol handshake and capabilities before use. No network listener, background
   service activation or remote authority. On Mac the user grants Accessibility and Screen
   Recording in System Settings. Require Input Monitoring for physical Escape and foreground
   takeover. On Windows respect the interactive desktop, integrity levels, OS prompts and
   secure desktop boundaries. Never automate consent or elevate around a refusal.
5. **Make access revocable.** Provide a visible stop control. Stop input and preview, close IPC
   and invalidate grants on stop, permission loss, lock, user switch, disconnect, update or exit.
   Require new consent to resume. Provide local disable and uninstall controls, explain how to
   revoke OS grants and support release and signing-key revocation.
6. **Qualify each signed build.** Test on attended native hardware with a disposable window and
   synthetic label. Verify preview isolation, denial, stop, revocation and cleanup on each target.
   Synthetic CI tests cover the report only. Windows x64 and arm64 each need native evidence.
