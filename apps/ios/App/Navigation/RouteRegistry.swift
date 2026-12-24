import RycoRuntime

/// Every route of the app, one line each. The compiler asks for the line when a
/// route joins the table in `packages/mobile-core`.
extension NavigationRouteName {
  var route: any AppRoute.Type {
    switch self {
    case .access: AccessRoute.self
    case .addProject: AddProjectRoute.self
    case .copyProject: CopyProjectRoute.self
    case .project: ProjectRoute.self
    case .projectSettings: ProjectSettingsRoute.self
    case .projectSourceControl: ProjectSourceControlRoute.self
    case .projectBranches: ProjectBranchesRoute.self
    case .projectCommit: ProjectCommitRoute.self
    case .projectChanges: ProjectChangesRoute.self
    case .projectCompare: ProjectCompareRoute.self
    case .projectPublish: ProjectPublishRoute.self
    case .projectNotes: ProjectNotesRoute.self
    case .projectExplorer: ProjectExplorerRoute.self
    case .projectNewIssue: ProjectNewIssueRoute.self
    case .projectIssue: ProjectIssueRoute.self
    case .projectWorkflowRun: ProjectWorkflowRunRoute.self
    case .projectWorkItem: ProjectWorkItemRoute.self
    case .projectPullRequests: ProjectPullRequestsRoute.self
    case .projectPullRequest: ProjectPullRequestRoute.self
    case .projectPullRequestFile: ProjectPullRequestFileRoute.self
    case .newTask: NewTaskRoute.self
    case .taskDetail: TaskDetailRoute.self
    case .scheduled: ScheduledRoute.self
    case .scheduleDetail: ScheduleDetailRoute.self
    case .scheduleEditor: ScheduleEditorRoute.self
    case .thread: ThreadRoute.self
    case .threadReview: ThreadReviewRoute.self
    case .threadReviewComment: ThreadReviewCommentRoute.self
    case .threadFiles: ThreadFilesRoute.self
    case .threadFile: ThreadFileRoute.self
    case .threadFileEdit: ThreadFileEditRoute.self
    case .threadFileSearch: ThreadFileSearchRoute.self
    case .threadScripts: ThreadScriptsRoute.self
    case .threadDevices: ThreadDevicesRoute.self
    case .threadServers: ThreadServersRoute.self
    case .threadBrowser: ThreadBrowserRoute.self
    case .threadTerminal: ThreadTerminalRoute.self
    case .threadDevice: ThreadDeviceRoute.self
    case .threadContinueElsewhere: ThreadContinueElsewhereRoute.self
    case .threadPromoteChat: ThreadPromoteChatRoute.self
    case .connections: ConnectionsRoute.self
    case .connectionsNew: ConnectionsNewRoute.self
    case .machineAccess: MachineAccessRoute.self
    case .search: SearchRoute.self
    case .settingsHub: SettingsHubRoute.self
    case .settingsWorkspace: SettingsWorkspaceRoute.self
    case .settingsProviderAccounts: SettingsProviderAccountsRoute.self
    case .settingsInbox: SettingsInboxRoute.self
    case .settingsArchived: SettingsArchivedRoute.self
    case .settingsNotifications: SettingsNotificationsRoute.self
    case .settingsAccount: SettingsAccountRoute.self
    case .settingsNodeSecurity: SettingsNodeSecurityRoute.self
    case .settingsNodeVerification: SettingsNodeVerificationRoute.self
    case .settingsMachines: SettingsMachinesRoute.self
    case .settingsMachine: SettingsMachineRoute.self
    case .settingsMachineProviders: SettingsMachineProvidersRoute.self
    case .settingsMachineProvider: SettingsMachineProviderRoute.self
    case .settingsMachineAgents: SettingsMachineAgentsRoute.self
    case .settingsMachineWork: SettingsMachineWorkRoute.self
    case .settingsMachineUsagePrices: SettingsMachineUsagePricesRoute.self
    case .settingsMachineImport: SettingsMachineImportRoute.self
    case .settingsMachineSystem: SettingsMachineSystemRoute.self
    case .settingsAppearance: SettingsAppearanceRoute.self
    case .settingsClientStorage: SettingsClientStorageRoute.self
    case .settingsAbout: SettingsAboutRoute.self
    case .settingsDiagnostics: SettingsDiagnosticsRoute.self
    case .settingsOpenSourceLicenses: SettingsOpenSourceLicensesRoute.self
    case .settingsOpenSourceLicense: SettingsOpenSourceLicenseRoute.self
    }
  }
}
