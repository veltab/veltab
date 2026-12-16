export const LOCALES = [
  "en",
  "zh-CN",
  "zh-TW",
  "ja",
  "ko",
  "de",
  "es",
  "ru",
] as const;

export type Locale = (typeof LOCALES)[number];

export const LOCALE_OPTIONS: ReadonlyArray<{
  code: Locale;
  label: string;
  short: string;
}> = [
  { code: "en", label: "English", short: "EN" },
  { code: "zh-CN", label: "简体中文", short: "简中" },
  { code: "zh-TW", label: "繁體中文", short: "繁中" },
  { code: "ja", label: "日本語", short: "日本語" },
  { code: "ko", label: "한국어", short: "한국어" },
  { code: "de", label: "Deutsch", short: "DE" },
  { code: "es", label: "Español", short: "ES" },
  { code: "ru", label: "Русский", short: "RU" },
];

export function isLocale(value: string | null | undefined): value is Locale {
  return (LOCALES as readonly string[]).includes(value ?? "");
}

export function resolveLocale(input: string | null | undefined): Locale {
  if (!input) return "en";
  if (isLocale(input)) return input;
  const tags = input
    .split(",")
    .map((part) => part.split(";")[0]?.trim().toLowerCase() ?? "")
    .filter(Boolean);
  for (const tag of tags) {
    if (
      tag === "zh-tw" ||
      tag === "zh-hk" ||
      tag === "zh-mo" ||
      tag.includes("hant")
    ) {
      return "zh-TW";
    }
    if (tag === "zh" || tag.startsWith("zh-")) return "zh-CN";
    if (tag === "ja" || tag.startsWith("ja-")) return "ja";
    if (tag === "ko" || tag.startsWith("ko-")) return "ko";
    if (tag === "de" || tag.startsWith("de-")) return "de";
    if (tag === "es" || tag.startsWith("es-")) return "es";
    if (tag === "ru" || tag.startsWith("ru-")) return "ru";
    if (tag === "en" || tag.startsWith("en-")) return "en";
  }
  return "en";
}

export function turnstileLanguage(locale: string): string {
  const resolved = resolveLocale(locale);
  if (resolved === "zh-CN") return "zh-cn";
  if (resolved === "zh-TW") return "zh-tw";
  return resolved;
}

export interface Messages {
  readonly browsers: string;
  readonly apiKeys: string;
  readonly usage: string;
  readonly billing: string;
  readonly audit: string;
  readonly newBrowser: string;
  readonly search: string;
  readonly searchPlaceholder: string;
  readonly all: string;
  readonly running: string;
  readonly ai: string;
  readonly human: string;
  readonly stopped: string;
  readonly starting: string;
  readonly failed: string;
  readonly start: string;
  readonly stop: string;
  readonly watch: string;
  readonly takeover: string;
  readonly delete: string;
  readonly name: string;
  readonly timezone: string;
  readonly language: string;
  readonly proxy: string;
  readonly tags: string;
  readonly create: string;
  readonly creating: string;
  readonly stopping: string;
  readonly deleting: string;
  readonly startingLabel: string;
  readonly deleteProfileBody: string;
  readonly startImmediately: string;
  readonly advancedSettings: string;
  readonly sectionBasic: string;
  readonly sectionFingerprint: string;
  readonly startImmediatelyHint: string;
  readonly proxyInvalid: string;
  readonly startUrlInvalid: string;
  readonly tagLimitHint: string;
  readonly optional: string;
  readonly nameRequired: string;
  readonly cancel: string;
  readonly signIn: string;
  readonly forgotSub: string;
  readonly resetSub: string;
  readonly email: string;
  readonly password: string;
  readonly yourName: string;
  readonly noAccount: string;
  readonly hasAccount: string;
  readonly signOut: string;
  readonly summary: (total: number, running: number, starting?: number) => string;
  readonly empty: string;
  readonly emptySteps: readonly (readonly [string, string])[];
  readonly emptyHint: string;
  readonly noMatch: string;
  readonly confirmDeleteProfile: (name: string) => string;
  readonly direct: string;
  readonly createKey: string;
  readonly keyName: string;
  readonly keyOnce: string;
  readonly copy: string;
  readonly copied: string;
  readonly revoke: string;
  readonly noKeys: string;
  readonly activeHours: string;
  readonly profileCount: string;
  readonly starts: string;
  readonly plan: string;
  readonly manageBilling: string;
  readonly billingSoon: string;
  readonly perMonth: string;
  readonly perYear: string;
  readonly planLine: (
    profiles: number,
    concurrent: number,
    hours: number,
  ) => string;
  readonly overageLine: (rate: number) => string;
  readonly byoIncluded: string;
  readonly currentPlan: string;
  readonly overageDue: (hours: string, usd: string) => string;
  readonly upgradeTo: (name: string) => string;
  readonly grid: string;
  readonly list: string;
  readonly error: string;
  readonly retry: string;
  readonly verifyEmail: string;
  readonly resendVerify: string;
  readonly verifySent: string;
  readonly botCheck: string;
  readonly backend: string;
  readonly backendCloud: string;
  readonly backendNode: string;
  readonly nodeOffline: string;
  readonly nodeOnline: string;
  readonly nodePriority: string;
  readonly noNodes: string;
  readonly clone: string;
  readonly snapshots: string;
  readonly newSnapshot: string;
  readonly snapshotLabel: string;
  readonly noSnapshots: string;
  readonly restore: string;
  readonly confirmRestore: (name: string) => string;
  readonly confirmDeleteSnapshot: (name: string) => string;
  readonly preRestore: string;
  readonly more: string;
  readonly mcpTitle: string;
  readonly mcpHint: string;
  readonly passwordTab: string;
  readonly codeTab: string;
  readonly sendCode: string;
  readonly codeSent: string;
  readonly code: string;
  readonly forgotPassword: string;
  readonly resetPassword: string;
  readonly resetSent: string;
  readonly newPassword: string;
  readonly setPassword: string;
  readonly passwordResetDone: string;
  readonly backToSignIn: string;
  readonly google: string;
  readonly github: string;
  readonly orDivider: string;
  readonly activateTitle: string;
  readonly activateHint: string;
  readonly activateSuffix: string;
  readonly resendActivation: string;
  readonly checkActivation: string;
  readonly activateSent: string;
  readonly back: string;
  readonly save: string;
  readonly saved: string;
  readonly loadFailed: string;
  readonly noPermission: string;
  readonly detail: string;
  readonly remoteTitle: string;
  readonly remoteRunning: string;
  readonly remoteStopped: string;
  readonly takeoverLease: string;
  readonly leaseNone: string;
  readonly leaseLeft: (clock: string) => string;
  readonly leaseExpiresAt: (when: string) => string;
  readonly leaseHeld: string;
  readonly leaseUnknown: string;
  readonly releaseControl: string;
  readonly leaseStillHeld: string;
  readonly connection: string;
  readonly cdpEndpoint: string;
  readonly mcpEndpoint: string;
  readonly browserSettings: string;
  readonly stopFirstHint: string;
  readonly saveAndRestart: string;
  readonly proxyAppliesNextStart: string;
  readonly proxyHint: string;
  readonly proxyPlaceholder: string;
  readonly tagsHint: string;
  readonly statusInfo: string;
  readonly createdAt: string;
  readonly viewers: string;
  readonly controller: string;
  readonly controllerHuman: string;
  readonly controllerAutomation: string;
  readonly controllerIdle: string;
  readonly controllerUnknown: string;
  readonly account: string;
  readonly changePassword: string;
  readonly currentPassword: string;
  readonly passwordChanged: string;
  readonly nodes: string;
  readonly nodeHealthy: string;
  readonly nodeCapacity: (running: number, capacity: number) => string;
  readonly ownNode: string;
  readonly platformNode: string;
  readonly newNodeToken: string;
  readonly nodeTokenOnce: string;
  readonly nodeTokenExpires: (when: string) => string;
  readonly confirmDeleteNode: (name: string) => string;
  readonly scope: string;
  readonly scopeRead: string;
  readonly scopeWrite: string;
  readonly expiresIn: string;
  readonly expiresNever: string;
  readonly expiresDays: (days: number) => string;
  readonly expiresAt: string;
  readonly lastUsed: string;
  readonly neverUsed: string;
  readonly expired: string;
  readonly revoked: string;
  readonly created: string;
  readonly key: string;
  readonly action: string;
  readonly usageByBrowser: string;
  readonly period: (start: string, end: string) => string;
  readonly activeTime: string;
  readonly startsShort: string;
  readonly noUsage: string;
  readonly hoursShort: (hours: string) => string;
  readonly minutesShort: (minutes: number) => string;
  readonly secondsShort: (seconds: number) => string;
  readonly adminOverview: string;
  readonly refresh: string;
  readonly noAccess: string;
  readonly console: string;
  readonly adminUsers: string;
  readonly adminBrowsers: string;
  readonly adminNodes: string;
  readonly showPassword: string;
  readonly hidePassword: string;
  readonly theme: string;
  readonly adminRunning: string;
  readonly adminSearch: string;
  readonly adminEmpty: string;
  readonly cloned: string;
  // Additional UI strings unified across console, auth, admin & pickers
  readonly authCreateTitle: string;
  readonly authLoginTitle: string;
  readonly authCreateAction: string;
  readonly authCreateLink: string;
  readonly authNamePlaceholder: string;
  readonly authNewPasswordPlaceholder: string;
  readonly authCurrentPasswordPlaceholder: string;
  readonly authPasswordMinHint: string;
  readonly authActivationEmailNotice: string;
  readonly switchThemeLabel: string;
  readonly switchLanguageLabel: string;
  readonly calibratedChanged: string;
  readonly calibratedUnchanged: string;
  readonly controllingBadge: (clock?: string) => string;
  readonly watchingReadOnly: string;
  readonly playerConnecting: string;
  readonly playerConnected: string;
  readonly playerReconnecting: string;
  readonly playerDisconnected: string;
  readonly playerConnectFailed: string;
  readonly playerTimeout: string;
  readonly playerReconnect: string;
  readonly playerDisconnect: string;
  readonly playerQuality: string;
  readonly playerQualitySmooth: string;
  readonly playerQualityClear: string;
  readonly playerQualityClearLocked: string;
  readonly playerScale: string;
  readonly playerScaleFit: string;
  readonly playerScaleOriginal: string;
  readonly playerScaleStretch: string;
  readonly playerFullscreen: string;
  readonly playerPaste: string;
  readonly playerCamera: string;
  readonly playerCameraUnavailable: string;
  readonly playerViewers: (count: number) => string;
  readonly playerHeldByOther: string;
  readonly playerHeldBySelf: string;
  readonly playerTakeOverHere: string;
  readonly playerLeaseExpired: string;
  readonly returnToAi: string;
  readonly popOut: string;
  readonly disconnectView: string;
  readonly runningReadyHint: string;
  readonly envSelfcheckTitle: string;
  readonly checkProxy: string;
  readonly calibrateTzLang: string;
  readonly fingerprintSelfcheck: string;
  readonly startForEnvCheckHint: string;
  readonly platformLabel: string;
  readonly screenLabel: string;
  readonly regionLabel: string;
  readonly apiKeysSubtitle: string;
  readonly connectAiTitle: string;
  readonly connectAiSub: string;
  readonly quotaOf: (used: string, limit: string) => string;
  readonly concurrentLabel: string;
  readonly activeHoursShort: string;
  readonly planActiveBadge: string;
  readonly renewsOn: (date: string) => string;
  readonly currentBillingCycle: string;
  readonly planBrowsersUnit: string;
  readonly planConcurrentUnit: string;
  readonly planActiveHoursUnit: string;
  readonly byoNotMetered: string;
  readonly billingInterval: string;
  readonly monthly: string;
  readonly yearlySave: string;
  readonly resident: string;
  readonly cameraPassthrough: string;
  readonly cameraPassthroughHint: string;
  readonly residentHint: string;
  readonly markResident: string;
  readonly unmarkResident: string;
  readonly vaultCredentials: string;
  readonly vaultCredentialsHint: string;
  readonly vaultNone: string;
  readonly copyUsername: string;
  readonly copyPassword: string;
  readonly vault: string;
  readonly vaultHint: string;
  readonly vaultSite: string;
  readonly vaultNote: string;
  readonly vaultAdd: string;
  readonly vaultEdit: string;
  readonly vaultEmpty: string;
  readonly vaultSearch: string;
  readonly vaultBrowser: string;
  readonly vaultNoBrowser: string;
  readonly vaultDeleteBody: string;
  readonly vaultShow: string;
  readonly vaultHide: string;
  readonly vaultKeepPassword: string;
  readonly vaultName: string;
  readonly vaultAgentAccess: string;
  readonly vaultUseAutomatically: string;
  readonly vaultAskFirst: string;
  readonly selectTimezone: string;
  readonly searchTimezone: string;
  readonly noTimezoneFound: string;
  readonly selectLanguage: string;
  readonly searchLanguage: string;
  readonly noLanguageFound: string;
  readonly showingOf: (shown: number, total: number) => string;
  readonly nextPage: string;
  readonly statusUnverified: string;
  readonly statusActive: string;
  readonly logInFirst: string;
  readonly adminOverviewTitle: string;
  readonly recentAccounts: string;
  readonly kindLabel: string;
  readonly startUrl: string;
  readonly extensions: string;
  readonly installExtension: string;
  readonly extensionRestartHint: string;
  readonly noExtensions: string;
  readonly auditLog: string;
  readonly time: string;
  readonly actor: string;
  readonly auditEmpty: string;
  readonly stopAll: string;
  readonly startSelected: string;
  readonly stopSelected: string;
  readonly deleteSelected: string;
  readonly confirmDeleteSelected: (n: number) => string;
  readonly backup: string;
  readonly exportBackup: string;
  readonly importBackup: string;
  readonly backupPassword: string;
  readonly overwriteExisting: string;
  readonly logs: string;
  readonly diskUsage: string;
  readonly cleanCache: string;
  readonly cacheCleaned: string;
  readonly notifyWebhook: string;
  readonly notifications: string;
  readonly loadMore: string;
  readonly navGroupWorkspace: string;
  readonly navGroupAccess: string;
  readonly navGroupAccount: string;
  readonly navGroupManage: string;
  readonly navGroupPlatform: string;
  readonly notifyWebhookSecret: string;
  readonly notifyTest: string;
  readonly idleStopMinutes: string;
  readonly autoSnapshotHours: string;
  readonly forceTakeover: string;
  readonly engine: string;
  readonly bundledEngine: string;
  readonly latestEngine: string;
  readonly updateAvailable: string;
  readonly selectedCount: (n: number) => string;
  readonly backupResult: (restored: number, skipped: number) => string;
  readonly tagline: string;
  readonly username: string;
  readonly signInFailed: string;
  readonly backupDownloaded: string;
  readonly backupRestored: string;
  readonly newBrowserProfile: string;
  readonly noProfilesTitle: string;
  readonly noProfilesDesc: string;
  readonly browserCreated: string;
  readonly createFailed: string;
  readonly proxyCreateLabel: string;
  readonly startUrlOptional: string;
  readonly humanControl: string;
  readonly aiOperating: string;
  readonly liveViewTitle: string;
  readonly liveViewDesc: string;
  readonly watchInline: string;
  readonly takeoverControl: string;
  readonly startBrowser: string;
  readonly snapshotCreated: string;
  readonly snapshotRestored: string;
  readonly extInstalled: string;
  readonly noLogs: string;
  readonly autoFollowExitIp: string;
  readonly actionFailed: string;
  readonly controlAcquired: string;
  readonly check: string;
  readonly backupPasswordHint: string;
  readonly restorePasswordHint: string;
  readonly loading: string;
  readonly backupFailed: string;
  readonly restoreFailed: string;
  readonly cloneFailed: string;
  readonly proxyCheckFailed: string;
  readonly selectAll: string;
  readonly clearSelection: string;
  readonly overwriteHint: string;
  readonly cacheLabel: string;
  readonly totalLabel: string;
  readonly humanHolder: (holder: string) => string;
  readonly confirmDeleteExtension: (name: string) => string;
  // Shared console pilot (command palette, migrate, banner, gallery)
  readonly commandPlaceholder: string;
  readonly commandPages: string;
  readonly commandBrowsers: string;
  readonly commandActions: string;
  readonly resetFilters: string;
  readonly migrate: string;
  readonly migrateToNode: string;
  readonly migrateToCloud: string;
  readonly migrateConfirmNode: string;
  readonly migrateConfirmCloud: string;
  readonly maintenanceMode: string;
  readonly maintenanceTitle: string;
  readonly maintenanceHint: string;
  readonly dismissAnnouncement: string;
  readonly designSystem: string;
  readonly designSystemHint: string;
  readonly dsVariants: string;
  readonly dsSizes: string;
  readonly dsStates: string;
  readonly dsDisabled: string;
  readonly remove: string;
  readonly dismiss: string;
  readonly discardChanges: string;
  readonly unsavedChanges: string;
  readonly menu: string;
  readonly trialBadge: string;
  readonly trialDaysLeft: (days: number) => string;
  readonly trialHours: (used: string, cap: number) => string;
  readonly trialNote: string;
  readonly upgradeNow: string;
  readonly sectionProxy: string;
  readonly sectionPlatform: string;
  readonly engineAdminHint: string;
  readonly sectionDanger: string;
  readonly expandSection: string;
  readonly collapseSection: string;
  readonly optimisticFailed: string;
  readonly nodeRestricted: string;
  readonly stateNodeOffline: string;
  readonly stateStopping: string;
  readonly rowActionFailed: string;
  readonly viewOnlyNotice: string;
  readonly preview: string;
  readonly runningFor: string;
  readonly rename: string;
  readonly humanTakeover: string;
  readonly humanTakingOver: (holder: string) => string;
  readonly abnormal: string;
  readonly node: string;
  readonly openInNewTab: string;
  readonly proxyOfName: (name: string) => string;
  readonly quotaHeadsUp: (active: string, limit: string) => string;
  readonly containsResident: (n: number) => string;
  readonly batchFailedSummary: (
    n: number,
    details: string,
    action?: "start" | "stop",
  ) => string;

  readonly sectionIdentity: string;
  readonly watchingBand: string;
  readonly controlSelfBand: string;
  readonly renewLease: string;
  readonly migrateExitNote: string;
  readonly addTag: string;
  readonly restricted: string;
  readonly protocol: string;
  readonly address: string;
  readonly proxyAddressPlaceholder: string;
  readonly proxyMaskedReenter: string;
  readonly exitPlace: string;
  readonly proxyConnected: string;
  readonly fingerprintSeed: string;
  readonly useLocalCamera: string;
  readonly selfcheckAllPass: (n: number) => string;
  readonly selfcheckIssues: (n: number) => string;
  readonly selfcheckNotRun: string;
  readonly selfcheckNeedsRun: string;
  readonly vaultCount: (n: number) => string;
  readonly extensionCount: (n: number) => string;
  readonly none: string;
  readonly autoSnapshotLabel: string;
  readonly idleStopLabel: string;
  readonly hoursUnit: string;
  readonly minutesUnit: string;
  readonly logsDisk: string;
  readonly deleteBrowser: string;
  readonly restartBrowser: string;
}
