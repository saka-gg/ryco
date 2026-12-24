/**
 * Explicitly audited mobile tests that may share a module cache.
 *
 * These exercise view models, codecs, and controllers over injected ports, plus
 * static source and config checks. They do not mock modules, replace globals,
 * read or stub the environment, install fake timers, or spy on shared objects,
 * and the module-level stores some of them touch are reset by their own hooks.
 * Keep new tests isolated by default; additions require inspecting test setup
 * and transitive runtime imports, then running this group with isolation
 * disabled and shuffled file/test order.
 *
 * state/environmentServerConfigs.test.ts stays isolated: it resets the shared
 * config store before each test but leaves its last snapshot behind.
 * perf/reactCompilerCoverage.test.ts stays isolated: it is the suite's longest
 * file and shares little of the module graph, and Vitest queues isolated files
 * first, so it starts at once instead of after every isolated file.
 */
export const MOBILE_PURE_TEST_FILES = [
  "config/env.test.ts",
  "plugins/withIosPersonalTeamCapabilities.test.ts",
  "src/components/anchoredMenuModel.test.ts",
  "src/connection/clientRuntimeMetroResolution.test.ts",
  "src/connection/metroStartupConfig.test.ts",
  "src/features/access/launchDecision.test.ts",
  "src/features/connection/connectionTone.test.ts",
  "src/features/e2ee/e2eeTrustUiSurface.test.ts",
  "src/features/files/htmlPreview.test.ts",
  "src/features/files/threadFileModel.test.ts",
  "src/features/files/threadFilesModel.test.ts",
  "src/features/home/homeChromeModel.test.ts",
  "src/features/home/homeScrollMemory.test.ts",
  "src/features/hostedHub/hostedTotpQr.test.ts",
  "src/features/identity/completionJournal.test.ts",
  "src/features/identity/nativeIdentityCancellation.test.ts",
  "src/features/identity/nativeIdentityPresentation.test.ts",
  "src/features/identity/nativeIdentityTransaction.test.ts",
  "src/features/identity/savedHubSessionModel.test.ts",
  "src/features/newTask/newTaskController.test.ts",
  "src/features/newTask/newTaskExecutionTarget.test.ts",
  "src/features/newTask/newTaskModel.test.ts",
  "src/features/newTask/repositoryStatus.test.ts",
  "src/features/projects/projectActions.test.ts",
  "src/features/review/reviewHighlighterEngine.test.ts",
  "src/features/review/shikiReviewHighlighter.test.ts",
  "src/features/settings/statistics/chartGeometry.test.ts",
  "src/features/sourceControl/sourceControlModel.test.ts",
  "src/features/terminal/terminalPreferences.test.ts",
  "src/features/threads/forkDestinationModel.test.ts",
  "src/features/threads/htmlRenderSourceLines.test.ts",
  "src/features/threads/modelPickerModel.test.ts",
  "src/features/threads/prCheckSummary.test.ts",
  "src/features/threads/sendThreadTurn.test.ts",
  "src/features/threads/sessionPolicyModel.test.ts",
  "src/features/threads/threadDeliveryNoticeModel.test.ts",
  "src/features/threads/threadPresentation.test.ts",
  "src/features/threads/threadTimelineList.test.ts",
  "src/lib/adaptive-navigation.test.ts",
  "src/lib/appearancePreferences.test.ts",
  "src/lib/layout.test.ts",
  "src/lib/modelDisplayName.test.ts",
  "src/lib/modelOptions.test.ts",
  "src/lib/native-glass-capability.test.ts",
  "src/lib/runWhileBusy.test.ts",
  "src/lib/typography.test.ts",
  "src/lib/webLink.test.ts",
  "src/native/composerEditorRevision.test.ts",
  "src/native/scrollEdgeEffects.test.ts",
  "src/navigation/lazyScreen.test.ts",
  "src/navigation/mvpRouteConfig.test.ts",
  "src/notifications/threadAlerts.logic.test.ts",
  "src/perf/mobileStartupImports.test.ts",
  "src/persistence/environmentSnapshotCodec.test.ts",
  "src/platform/ecdsa.fuzz.test.ts",
  "src/platform/ecdsa.test.ts",
  "src/platform/hostedSignInPreview.test.ts",
  "src/runtime/dependencyCompatibility.test.ts",
  "src/state/archivedThreadStubs.consumers.test.ts",
  "src/state/composerImageHydration.test.ts",
  "src/state/threadOutboxModel.test.ts",
  "src/state/threadTimeline.test.ts",
] as const;
