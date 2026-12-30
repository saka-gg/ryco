# RycoDesign

Ryco's look for the native iPhone app: colors, type, spacing, radii, motion, and the components
built from them. It holds no app logic and depends on nothing but SwiftUI. iOS 18 and later; it also
builds on macOS 15, so the tests can draw it without a simulator.

## Start

Apply `rycoRoot` once, at the root of the scene. Sheets and popovers inherit it.

```swift
WindowGroup {
  RootView().rycoRoot(typography: RycoTypography(baseSize: settings.fontSize))
}
```

Then use tokens where SwiftUI takes a color, a length, a shape or an animation:

```swift
VStack(alignment: .leading, spacing: .ryco.x2) {
  Text(task.title).rycoFont(.body, .bold)
  Text(task.path).rycoMono(.caption).foregroundStyle(.ryco.foregroundMuted)
}
.rycoCard()
.rycoAnimation(.resize, value: isExpanded)
```

- **Color**: `.ryco.accent` in a `ShapeStyle` or `Color` position. Both appearances are built in.
- **Text**: `.rycoFont(style, weight, leading:)`, not `.font`. A `Font` cannot carry a line height or
  the reader's base size; the modifier does both, and follows Dynamic Type.
- **Spacing**: `.ryco.x4` is 16 pt. Named margins: `listInset`, `pageInset`, `touchTarget`.
- **Radius**: `.ryco(.card)` is a shape; `RycoRadius.card.rawValue` is the number.
- **Motion**: `.rycoAnimation(.enter, value:)` and `.rycoReveal()` respect Reduce Motion. With
  `withAnimation`, use `RycoMotion.enter.animation(reduceMotion:)`.

`RycoDesignGallery` shows every token and component. Push it on a `NavigationStack` in a debug build.

## Rules

1. **Native controls first.** Use `NavigationStack`, `.toolbar`, `.searchable`, `List`, `Menu`,
   `.sheet`, `Toggle` and `Picker` as they are; the root tint colors them. An alert is `.rycoAlert`:
   the system's, without that tint. Only build a component for what the system does not have. In a
   system toolbar, use a plain `Button`: the bar draws its own glass and back button.
2. **No side stripes.** Never put a thick colored line on the left edge of a card, message or row.
   Show state with an icon, a label or a `RycoStatusPill`.
3. **No loose values.** Colors come from `.ryco`, text sizes from `rycoFont(style)`. If a design needs
   a value that is not here, add a token.
4. **Popovers are dark grey** (`.ryco.popover`), without a blue tint. `rycoPopover` does it.
5. **Glass only floats.** Use `rycoGlass` for something above moving content, never for a card in a
   list. Before iOS 26 it is an opaque surface, so do not rely on seeing through it.

## Names

### Tokens

A color keeps its CSS name in camel case: `--color-foreground-muted` is `.ryco.foregroundMuted`. A
test compares every value with `apps/mobile/global.css` while that file exists. These colors were
written in component files before and have no CSS name: `merged`, `machineConnected`,
`machineConnecting`, `machineNotice`, `machineOffline`, `machineAvatar`, `machineIcon`,
`machineManage`, `spinner`.

| Old                                   | New                                                       |
| ------------------------------------- | --------------------------------------------------------- |
| `text-3xs`, `2xs`, `xs`, `sm`         | `.micro`, `.caption`, `.label`, `.footnote`               |
| `text-base`, `lg`, `xl`, `2xl`, `3xl` | `.body`, `.headline`, `.title`, `.largeTitle`, `.display` |
| `font-ryco-medium`, `font-ryco-bold`  | `.medium`, `.bold`                                        |
| `px-4`, `gap-2.5`                     | `.ryco.x4`, `.ryco.x2_5`                                  |
| `rounded-xl`, `2xl`, `[22px]`         | `.control`, `.card`, `.panel`                             |
| `MOBILE_CODE_SURFACE`                 | `RycoTypography.codeSurface`                              |
| `lib/motion.ts`                       | `RycoMotion`                                              |

### Components

| React Native                              | Swift                                                             |
| ----------------------------------------- | ----------------------------------------------------------------- |
| `AppText`                                 | `Text` with `.rycoFont`                                           |
| `AppTextInput`                            | `RycoTextField`, `.rycoInputSurface()`                            |
| `AppSymbol`, `icons`                      | `RycoSymbol` (SF Symbols), `RycoGlyphIcon` (Tabler)               |
| `GlassSurface`                            | `.rycoGlass()`                                                    |
| `MotionReveal`                            | `.rycoReveal()`                                                   |
| `RycoWordmark`, `HighlightedText`         | `RycoWordmark`, `RycoHighlightedText`                             |
| `PairingQrCode`, `logo_letter_only.svg`   | `RycoQRCode`, `RycoLogo`                                          |
| `AnchoredMenu`                            | `RycoMenu`; searchable: `RycoMenuPanel` in `.rycoPopover`         |
| `AnchoredPopover`                         | `.rycoPopover`                                                    |
| `BottomSheet`                             | `.rycoSheet`                                                      |
| `SidebarUndoNoticeHost`                   | `.rycoToast`                                                      |
| `ConfirmDialogHost`                       | `.rycoAlert`                                                      |
| `OverlayPortal`                           | not needed                                                        |
| `ChipBar`, `SegmentedControl`             | `RycoChipBar`, `RycoSegmentedControl`                             |
| `OptionRow`, `FloatingActionButton`       | `RycoOptionRow`, `RycoFloatingActionButton`                       |
| `HeaderIconButton`                        | `RycoHeaderIconButton`; as a menu's label: `RycoHeaderIcon`       |
| `NavigationHeaderButton`                  | `RycoNavigationButton`                                            |
| `CopyTextButton`                          | `RycoCopyButton`                                                  |
| `EmptyState`, `ErrorBanner`               | `RycoEmptyState`, `RycoErrorBanner`                               |
| `LoadingScreen`, `LoadingStrip`           | `RycoLoadingScreen`, `RycoLoadingStrip`                           |
| `StatusPill`, `ChangeRequestBadge`        | `RycoStatusPill`, `RycoChangeRequestBadge`                        |
| `CheckSummaryBadge`, `FollowUpQueueMark`  | `RycoCheckSummaryBadge`, `RycoFollowUpQueueMark`                  |
| `ProjectBadge`, `ProjectFavicon`          | `RycoProjectBadge`, `RycoProjectIcon` (the app loads the image)   |
| `ProviderIcon`, `SourceControlIcon`       | `RycoProviderIcon`, `RycoSourceControlIcon`                       |
| `MachineAvatar`, `DeviceIcon`             | `RycoMachineAvatar`, `RycoMachineIcon`                            |
| `MachinePickerButton`                     | `RycoMachinePicker`: `RycoMachineControl` with `RycoMachinePanel` |
| `ThreadSwipeable`                         | `RycoSwipeRow`; in a `List`, `.swipeActions`                      |
| the rows of the home screen               | `RycoInboxRow`, `RycoInboxHeading`, `RycoSlimLine` and theirs     |
| `TabLargeTitle`                           | `RycoLargeTitle`                                                  |
| a centered `Modal` form                   | `.rycoDialog`, `RycoChoiceRow`, `RycoStepperRow`                  |
| a pressable card row, a wrapping row      | `.buttonStyle(.rycoCard)`, `RycoFlow`                             |
| `ThreadTitlePill`, `ThreadHeaderFade`     | `RycoTitlePill`, `RycoHeaderFade`                                 |
| `FloatingThreadControl`                   | `RycoFloatingStatus`                                              |
| `ThreadNoticeBanners`, usage limit banner | `RycoNotice`                                                      |
| Request cards                             | `.rycoPromptCard`, `.buttonStyle(.rycoDecision())`                |
| Marker rows                               | `RycoDividerLabel`                                                |
| `E2eeUnverifiedHubNotice`, unknown sends  | `RycoWarningCard`                                                 |
| `E2eeSafetyNumberCard`, its checkbox      | `RycoCodeGroups`, `RycoAffirmation`                               |

Main buttons use `.buttonStyle(.rycoPrimary)`; custom rows and icons use `.buttonStyle(.rycoPress)`.

## Add a component

1. Check that no system control does it, and that no component here takes a new variant.
2. Take plain values and closures, not app models. Name it `Ryco…`, use tokens only, give icon-only
   buttons a label, and keep touch targets at 44 pt: `.rycoIconArea()` for a small icon,
   `RycoTouchRow` for several.
3. Show each of its states in `Sources/RycoDesign/Gallery/`.
4. Run the tests and look at the pictures, in both appearances:

```sh
swift test
open ~/Library/Caches/ryco-native/design-renders
xcodebuild -scheme RycoDesign -destination 'generic/platform=iOS Simulator' build
```

The pictures are drawn on macOS, off screen. That draws no Liquid Glass, materials, scroll views,
system controls or presentations. The gallery puts a still version or a note there, and the glass
surfaces show their opaque form. Check the real ones on a device.

## Licenses

DM Sans is under the SIL Open Font License (`Resources/Fonts/OFL.txt`). The glyphs in
`Marks.xcassets/Glyph` are from Tabler Icons, MIT (`Resources/TablerIcons-LICENSE.txt`). Those in
`Marks.xcassets/Line` are Ryco's own.
