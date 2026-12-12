# Dependency compatibility

Install with the Bun version in `packageManager` and `bun install --frozen-lockfile`.
The lockfile uses version 3 for parent-scoped overrides; do not regenerate it with an
older Bun release. The standalone `marketing` app has its own manifest and lockfile.

## Coupled upgrades

- Keep `vite-plus` and the `vite` alias on the same release. Vite Plus 1.5.1 bundles
  Vitest 5.1.0 and requires the exactly matching `@vitest/browser-playwright`; Vitest is
  not an independent upgrade. `vp fmt` and `vp lint` run the project's own `oxfmt` and
  `oxlint` before the bundled copies, so the root versions must match Vite Plus's
  bundled tools (Oxfmt 0.76.0, Oxlint 1.91.0 for 1.5.1). Older pins fail to load nested
  `vite.config.ts` files such as `marketing/`.
- TypeScript and `@effect/tsgo` must stay compatible; tsgo 0.53.4 supports TypeScript
  7.0.2.
- Upgrade Expo using its `bundledNativeModules.json` and `expo install --check`.
  Expo 57.0.21 expects React 19.2.3, React Native 0.86.3, keyboard-controller 1.21.9,
  gesture-handler 2.32.x, screens 4.26.x, Reanimated 4.5.1, and Worklets 0.10.1.
  Newer npm releases are not necessarily compatible with this SDK.
- Nitro Markdown 0.10.0 requires Nitro Modules `>=0.36.5 <0.37.0`. Retain the patched
  0.36.5 until the markdown integration is migrated as a unit.
- `effect` and every `@effect/*` package release together and must share one
  version. They are pinned to 4.0.5, the release that stops RPC clients dropping
  healthy connections when a ping tick runs late, stops atoms rebuilding forever on
  late reads of uninitialized dependencies, and makes synchronously re-entered
  `Effect.cached` effects safe. An Effect upgrade must port the two remaining local
  patches (the RPC client's request and heartbeat hooks, with the 8 s ping interval
  and a timeout of twice the interval layered on upstream's check that a ping went
  unanswered, and `@effect/platform-node`'s WebSocket-aware graceful shutdown) and
  check every consumer. The child-process stdin error listener patch is no longer
  needed: upstream handles input errors itself.
- Noble remains at the exact 2.3.0 versions recorded in the
  [protocol's dependency policy](relay-e2ee-protocol.md#142-primitive-dependencies-and-audit-lineage).
  A cryptographic dependency upgrade is a separate protocol change. CBOR upgrades
  must update `E2EE_CBOR_CODEC` and pass the byte-exact vector corpus.
- Electron 44 requires macOS 13 or newer. Its clipboard writes are asynchronous;
  menu callbacks must handle rejected promises. Keep the packaging minimum OS in sync.

## Security overrides

The root overrides pin fixed versions of `fast-uri`, `qs`, `@xmldom/xmldom`, and
`browserslist`, alongside the existing security pins. Refresh transitive resolutions
as well as direct dependencies when auditing; an unchanged parent can otherwise retain
an old vulnerable child.

Run `bun audit` at the repository root and again in `marketing/`. Each command
checks only the dependency graph in that directory's lockfile.

- `xcode>uuid` selects 11.1.1, which still supports CommonJS. A global override would
  also change Effect's newer UUID dependency.
- `query-string>decode-uri-component` selects 0.5.1. This release is ESM, so the
  `query-string@7.1.3` patch reads its default export. Keep the override and patch
  together until React Navigation updates its query-string dependency. The mobile
  dependency compatibility tests exercise both consumer paths.
- Uniwind's Metro peers follow Expo's 0.84.5. React Native's separate 0.87
  dependency resolves to 0.87.3. Neither path pulls in `image-size` 1.x.
  Avoid forcing a single Metro version across both toolchains.
- Expo CLI uses Zod 4 for devtools schemas. React Native SVG's `css-select`
  uses the ESM `css-what` parser. Check Expo exports for both platforms and the
  SVG selector tests after changing these pins.
- Mermaid uses KaTeX 0.18.11. Keep the diagram policy and SVG sanitization
  tests in place even when the renderer changes.
- Keep the `glob` upgrade with the `@electron/asar` and `rimraf` patches.
  Both assumed a callback API. The patches adapt those calls to promises and
  preserve Windows path handling. Run `packagingGlobs.test.ts` to check archive
  contents and installer cleanup. Only upgrade `minimatch` to 11 for consumers
  with the named-export API. ASAR and dir-compare still call the module directly.

## Local patches

Versioned patches contain application behavior as well as packaging fixes. Port
them against pristine upstream source and compare the resulting behavior before
changing `patchedDependencies`. In particular, the list, navigation, and Expo JSI
patches must survive upgrades. The list patch also carries web-entry (`react.*`) behavior:
the per-item `getEstimatedItemSize` prop (upstream 3.6.0 still has none), and an initial
scroll to the end that completes once the scroller is pinned at its end. 3.3.10 counts the
footer twice in that target, so the scroll never arrives and the transcript waited for a
100 ms fallback timer; 3.6.0 no longer counts it twice, so an upgrade may drop that part
once `apps/web/src/components/chat/legendListWebPatch.browser.tsx` passes without it.
The Pierre patch exposes the mobile parser and type subpaths without importing the
browser entry point.

After upgrading MSW, regenerate `apps/web/test/public/mockServiceWorker.js` with the
installed CLI (the root `msw.workerDirectory` entry points at that directory). This
is the test-only worker: it lives outside `apps/web/public`, so production builds do
not ship it, and the browser test config serves it at the site root. It is distinct
from the hosted PWA's static-shell service worker.
