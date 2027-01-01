import { contextBridge, ipcRenderer } from 'electron';
import type {
  AiChatMessage,
  AutomationDryRunResult,
  AutomationPipelineStep,
  AutomationTaskRecord,
  DbCoverageStats,
  DeepSeekAccountState,
  DeepSeekSettings,
  FdcPluginManifest,
  FdcSkillDetail,
  FdcSkillSummary,
  KlineAdjustMode,
  LimitStreakBoard,
  LlmRegistrySnapshot,
  MathScreenerRequest,
  MathScreenerResponse,
  MultiModelSetRequest,
  MultiModelSetResponse,
  PinganAiInsight,
  PinganInsightFetchResult,
  SavedMathModel,
  SavedModelCombination,
  StockDetailBundle,
  SyncProgressEvent,
  SyncTaskKind,
  ThsAccountView,
  ThsPoolSummary,
  UpdaterState,
  WorkspaceFolder,
  WorkspaceSessionDetail,
  WorkspaceSessionSummary,
} from '../shared/types';
import type { AiStreamEvent } from '../main/harness/deepseek-agent';

export const fdcApi = {
  setTheme: (isDark: boolean): Promise<boolean> => ipcRenderer.invoke('ui:set-theme', isDark),
  quitApp: (): Promise<void> => ipcRenderer.invoke('app:quit'),
  openConfigDir: (): Promise<string> => ipcRenderer.invoke('app:open-config-dir'),

  // Database & Explorer
  getDbStats: (): Promise<DbCoverageStats> => ipcRenderer.invoke('db:stats'),
  seedDemoData: (): Promise<{ stocks: number; bars: number; stats: DbCoverageStats }> =>
    ipcRenderer.invoke('db:seed-demo'),
  getStockDetail: (
    thscode: string,
    period: 'annual' | 'quarterly' = 'quarterly',
    adjust: KlineAdjustMode = 'forward',
    maxBars = 3000,
  ): Promise<StockDetailBundle> =>
    ipcRenderer.invoke('db:stock-detail', thscode, period, adjust, maxBars),
  toggleWatchlist: (thscode: string, forceState?: boolean): Promise<boolean> =>
    ipcRenderer.invoke('db:toggle-watchlist', thscode, forceState),
  batchWatchlist: (thscodes: string[]): Promise<number> =>
    ipcRenderer.invoke('db:batch-watchlist', thscodes),
  exportCsv: (
    csvContent: string,
    defaultName: string,
  ): Promise<{ saved: boolean; filePath?: string }> =>
    ipcRenderer.invoke('db:export-csv', csvContent, defaultName),

  getLimitStreakBoard: (daysAgo = 0): Promise<LimitStreakBoard> =>
    ipcRenderer.invoke('db:limit-streak-board', daysAgo),

  // Ping An Securities AI Insight
  getCachedPinganInsights: (thscodes: string[]): Promise<PinganAiInsight[]> =>
    ipcRenderer.invoke('pingan:get-cached', thscodes),
  fetchPinganInsights: (thscodes: string[]): Promise<PinganInsightFetchResult> =>
    ipcRenderer.invoke('pingan:fetch', thscodes),
  removePinganInsights: (thscodes: string[]): Promise<void> =>
    ipcRenderer.invoke('pingan:remove', thscodes),

  // HiThink Account Pool
  listAccounts: (): Promise<{ accounts: ThsAccountView[]; summary: ThsPoolSummary }> =>
    ipcRenderer.invoke('ths:list-accounts'),
  addAccount: (input: {
    label: string;
    accountHint?: string;
    apiKey?: string;
    qpsLimit?: number;
    concurrencyLimit?: number;
  }): Promise<{ created: ThsAccountView; accounts: ThsAccountView[]; summary: ThsPoolSummary }> =>
    ipcRenderer.invoke('ths:add-account', input),
  batchImportAccounts: (
    rawText: string,
    defaultQps?: number,
  ): Promise<{ count: number; accounts: ThsAccountView[]; summary: ThsPoolSummary }> =>
    ipcRenderer.invoke('ths:batch-import', rawText, defaultQps),
  updateAccount: (
    id: string,
    patch: Partial<{
      label: string;
      accountHint: string;
      apiKey: string;
      enabled: boolean;
      qpsLimit: number;
      concurrencyLimit: number;
    }>,
  ): Promise<{ updated: ThsAccountView; accounts: ThsAccountView[]; summary: ThsPoolSummary }> =>
    ipcRenderer.invoke('ths:update-account', id, patch),
  removeAccount: (
    id: string,
  ): Promise<{ accounts: ThsAccountView[]; summary: ThsPoolSummary }> =>
    ipcRenderer.invoke('ths:remove-account', id),
  checkAccount: (
    id: string,
  ): Promise<{ account: ThsAccountView; accounts: ThsAccountView[]; summary: ThsPoolSummary }> =>
    ipcRenderer.invoke('ths:check-account', id),
  checkAllAccounts: (): Promise<{ accounts: ThsAccountView[]; summary: ThsPoolSummary }> =>
    ipcRenderer.invoke('ths:check-all'),
  openIsolatedThsPortal: (params: {
    accountId: string;
    label: string;
    partitionId: string;
  }): Promise<{ ok: boolean; partitionId: string }> =>
    ipcRenderer.invoke('ths:open-portal', params),

  // Concurrent Data Sync
  getSyncStatus: (): Promise<SyncProgressEvent | null> => ipcRenderer.invoke('sync:status'),
  startSyncTask: (
    kind: SyncTaskKind,
    options?: { scope?: 'watchlist' | 'top200' | 'all'; thscode?: string; report?: string },
  ): Promise<SyncProgressEvent> => ipcRenderer.invoke('sync:start', kind, options),
  cancelSyncTask: (): Promise<boolean> => ipcRenderer.invoke('sync:cancel'),
  onSyncProgress: (cb: (evt: SyncProgressEvent) => void): (() => void) => {
    const handler = (_e: unknown, evt: SyncProgressEvent) => cb(evt);
    ipcRenderer.on('sync:progress', handler);
    return () => ipcRenderer.removeListener('sync:progress', handler);
  },

  // Math Screener & Multi-Model Set Algebra
  executeMathScreener: (req: MathScreenerRequest): Promise<MathScreenerResponse> =>
    ipcRenderer.invoke('math:execute', req),
  executeMathSetOperation: (req: MultiModelSetRequest): Promise<MultiModelSetResponse> =>
    ipcRenderer.invoke('math:execute-set-op', req),
  listMathModels: (): Promise<SavedMathModel[]> => ipcRenderer.invoke('math:list-models'),
  saveMathModel: (input: {
    id?: string;
    name: string;
    description?: string;
    category?: SavedMathModel['category'];
    pinned?: boolean;
    sourceBuiltInId?: string;
    request: MathScreenerRequest;
  }): Promise<{ saved: SavedMathModel; models: SavedMathModel[] }> =>
    ipcRenderer.invoke('math:save-model', input),
  updateMathModelMeta: (
    id: string,
    patch: {
      name?: string;
      description?: string;
      category?: SavedMathModel['category'];
      pinned?: boolean;
    },
  ): Promise<{ updated: SavedMathModel; models: SavedMathModel[] }> =>
    ipcRenderer.invoke('math:update-model-meta', id, patch),
  duplicateMathModel: (
    id: string,
    customName?: string,
  ): Promise<{ duplicated: SavedMathModel; models: SavedMathModel[] }> =>
    ipcRenderer.invoke('math:duplicate-model', id, customName),
  deleteMathModel: (id: string): Promise<{ models: SavedMathModel[] }> =>
    ipcRenderer.invoke('math:delete-model', id),
  listMathCombinations: (): Promise<SavedModelCombination[]> =>
    ipcRenderer.invoke('math:list-combinations'),
  saveMathCombination: (input: {
    id?: string;
    name: string;
    description?: string;
    request: MultiModelSetRequest;
  }): Promise<{ saved: SavedModelCombination; combinations: SavedModelCombination[] }> =>
    ipcRenderer.invoke('math:save-combination', input),
  deleteMathCombination: (id: string): Promise<{ combinations: SavedModelCombination[] }> =>
    ipcRenderer.invoke('math:delete-combination', id),

  // DSH Plugins & Skills
  listPlugins: (): Promise<{ plugins: FdcPluginManifest[]; userPluginsDir: string }> =>
    ipcRenderer.invoke('harness:list-plugins'),
  togglePlugin: (id: string, enabled: boolean): Promise<FdcPluginManifest[]> =>
    ipcRenderer.invoke('harness:toggle-plugin', id, enabled),
  deletePlugin: (id: string): Promise<FdcPluginManifest[]> =>
    ipcRenderer.invoke('harness:delete-plugin', id),
  runPluginBoard: (id: string): Promise<MathScreenerResponse> =>
    ipcRenderer.invoke('harness:run-plugin-board', id),
  invokePluginTool: (
    toolName: string,
    args?: Record<string, any>,
  ): Promise<{ pluginId: string; output: unknown }> =>
    ipcRenderer.invoke('harness:invoke-tool', toolName, args),
  onExtensionsChanged: (cb: () => void): (() => void) => {
    const handler = () => cb();
    ipcRenderer.on('harness:extensions-changed', handler);
    return () => ipcRenderer.removeListener('harness:extensions-changed', handler);
  },
  listSkills: (): Promise<{ skills: FdcSkillSummary[]; userSkillsDir: string }> =>
    ipcRenderer.invoke('harness:list-skills'),
  getSkill: (name: string): Promise<FdcSkillDetail | null> =>
    ipcRenderer.invoke('harness:get-skill', name),
  toggleSkill: (name: string, enabled: boolean): Promise<FdcSkillSummary[]> =>
    ipcRenderer.invoke('harness:toggle-skill', name, enabled),
  saveSkill: (input: {
    name: string;
    title: string;
    description: string;
    tags: string[];
    slashCommand?: string;
    markdownBody: string;
  }): Promise<{ detail: FdcSkillDetail; skills: FdcSkillSummary[] }> =>
    ipcRenderer.invoke('harness:save-skill', input),
  deleteSkill: (name: string): Promise<{ skills: FdcSkillSummary[] }> =>
    ipcRenderer.invoke('harness:delete-skill', name),
  openFolder: (targetPath: string): Promise<string> =>
    ipcRenderer.invoke('harness:open-folder', targetPath),

  // DeepSeek Official Account OAuth & Wallet Balance
  getDeepSeekAccountState: (): Promise<DeepSeekAccountState> =>
    ipcRenderer.invoke('deepseek-account:get-state'),
  refreshDeepSeekAccount: (): Promise<DeepSeekAccountState> =>
    ipcRenderer.invoke('deepseek-account:refresh'),
  signInDeepSeekAccount: (): Promise<DeepSeekAccountState> =>
    ipcRenderer.invoke('deepseek-account:sign-in'),
  cancelDeepSeekSignIn: (): Promise<DeepSeekAccountState> =>
    ipcRenderer.invoke('deepseek-account:cancel-sign-in'),
  signOutDeepSeekAccount: (): Promise<DeepSeekAccountState> =>
    ipcRenderer.invoke('deepseek-account:sign-out'),
  onDeepSeekAccountState: (cb: (st: DeepSeekAccountState) => void): (() => void) => {
    const handler = (_e: unknown, st: DeepSeekAccountState) => cb(st);
    ipcRenderer.on('deepseek-account:state', handler);
    return () => ipcRenderer.removeListener('deepseek-account:state', handler);
  },

  // Multi-Provider LLM Registry
  getLlmRegistry: (): Promise<LlmRegistrySnapshot> => ipcRenderer.invoke('llm:get-registry'),
  selectLlmRoute: (
    providerId: string,
    modelId?: string,
    thinkingEnabled?: boolean,
  ): Promise<LlmRegistrySnapshot> =>
    ipcRenderer.invoke('llm:select-route', providerId, modelId, thinkingEnabled),
  upsertLlmProvider: (input: {
    id?: string;
    kind: 'deepseek-official' | 'catalog' | 'custom';
    providerKey: string;
    displayName: string;
    protocol: 'openai' | 'anthropic';
    baseURL: string;
    apiKey?: string;
    models: string[];
    defaultModel?: string;
    setActive?: boolean;
  }): Promise<LlmRegistrySnapshot> => ipcRenderer.invoke('llm:upsert-provider', input),
  removeLlmProvider: (id: string): Promise<LlmRegistrySnapshot> =>
    ipcRenderer.invoke('llm:remove-provider', id),

  // AI Agent & Chat Stream
  getAiSettings: (): Promise<DeepSeekSettings> => ipcRenderer.invoke('ai:get-settings'),
  updateAiSettings: (
    patch: Partial<{
      baseURL: string;
      model: string;
      apiKey: string;
      thinkingEnabled: boolean;
      temperature: number;
      maxTokens: number;
    }>,
  ): Promise<DeepSeekSettings> => ipcRenderer.invoke('ai:update-settings', patch),
  discoverAiModels: (
    providerId?: string,
  ): Promise<{ ok: boolean; models: string[]; error?: string }> =>
    ipcRenderer.invoke('ai:discover-models', providerId),
  runAiChatTurn: (
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    prompt: string,
    contextStockCode: string | null,
    turnOptions?: {
      sessionId?: string;
      workspace?: { name: string; folderPath: string };
      overrideProviderId?: string;
      overrideModelId?: string;
      creatorMode?: boolean;
    },
  ): Promise<AiChatMessage> =>
    ipcRenderer.invoke('ai:chat-turn', history, prompt, contextStockCode, turnOptions),
  abortAiChat: (): Promise<boolean> => ipcRenderer.invoke('ai:abort'),
  onAiStream: (cb: (evt: AiStreamEvent) => void): (() => void) => {
    const handler = (_e: unknown, evt: AiStreamEvent) => cb(evt);
    ipcRenderer.on('ai:stream', handler);
    return () => ipcRenderer.removeListener('ai:stream', handler);
  },

  // Workspaces (Folders) & Persistent Mounted Sessions
  listWorkspaces: (): Promise<{
    workspaces: WorkspaceFolder[];
    sessions: WorkspaceSessionSummary[];
  }> => ipcRenderer.invoke('ws:list'),
  createWorkspace: (input: {
    name: string;
    customPath?: string;
  }): Promise<{
    created: WorkspaceFolder;
    workspaces: WorkspaceFolder[];
    sessions: WorkspaceSessionSummary[];
  }> => ipcRenderer.invoke('ws:create', input),
  pickWorkspaceDirectory: (): Promise<{
    picked: boolean;
    created?: WorkspaceFolder;
    workspaces?: WorkspaceFolder[];
    sessions?: WorkspaceSessionSummary[];
  }> => ipcRenderer.invoke('ws:pick-directory'),
  updateWorkspace: (
    id: string,
    patch: Partial<{ name: string; expanded: boolean; pinned: boolean }>,
  ): Promise<{ workspaces: WorkspaceFolder[]; sessions: WorkspaceSessionSummary[] }> =>
    ipcRenderer.invoke('ws:update', id, patch),
  deleteWorkspace: (
    id: string,
  ): Promise<{ workspaces: WorkspaceFolder[]; sessions: WorkspaceSessionSummary[] }> =>
    ipcRenderer.invoke('ws:delete', id),
  createWorkspaceSession: (input: {
    workspaceId?: string;
    title?: string;
    focusStock?: string | null;
  }): Promise<{
    session: WorkspaceSessionDetail;
    workspaces: WorkspaceFolder[];
    sessions: WorkspaceSessionSummary[];
  }> => ipcRenderer.invoke('ws:create-session', input),
  getWorkspaceSession: (sessionId: string): Promise<WorkspaceSessionDetail | null> =>
    ipcRenderer.invoke('ws:get-session', sessionId),
  saveWorkspaceSessionMessages: (
    sessionId: string,
    messages: AiChatMessage[],
    focusStock?: string | null,
  ): Promise<{
    session: WorkspaceSessionDetail;
    workspaces: WorkspaceFolder[];
    sessions: WorkspaceSessionSummary[];
  }> => ipcRenderer.invoke('ws:save-session-messages', sessionId, messages, focusStock),
  updateWorkspaceSessionMeta: (
    sessionId: string,
    patch: Partial<{ title: string; pinned: boolean; archived: boolean }>,
  ): Promise<{ workspaces: WorkspaceFolder[]; sessions: WorkspaceSessionSummary[] }> =>
    ipcRenderer.invoke('ws:update-session-meta', sessionId, patch),
  deleteWorkspaceSession: (
    sessionId: string,
  ): Promise<{ workspaces: WorkspaceFolder[]; sessions: WorkspaceSessionSummary[] }> =>
    ipcRenderer.invoke('ws:delete-session', sessionId),

  // Automation Tasks
  listAutomationTasks: (): Promise<AutomationTaskRecord[]> => ipcRenderer.invoke('auto:list'),
  upsertAutomationTask: (input: {
    id?: string;
    name: string;
    description?: string;
    enabled: boolean;
    frequency: AutomationTaskRecord['frequency'];
    timeOfDay: string;
    daysOfWeek?: number[];
    intervalMinutes?: number;
    intervalHours?: number;
    onlyTradingHours?: boolean;
    actionKind?: AutomationTaskRecord['actionKind'];
    steps?: AutomationPipelineStep[];
    mathModelId?: string;
    skillCommand?: string;
    prompt?: string;
    targetWorkspaceId?: string;
    autoAddWatchlist?: boolean;
  }): Promise<AutomationTaskRecord[]> => ipcRenderer.invoke('auto:upsert', input),
  toggleAutomationTask: (id: string, enabled: boolean): Promise<AutomationTaskRecord[]> =>
    ipcRenderer.invoke('auto:toggle', id, enabled),
  deleteAutomationTask: (id: string): Promise<AutomationTaskRecord[]> =>
    ipcRenderer.invoke('auto:delete', id),
  runAutomationTaskNow: (id: string): Promise<AutomationTaskRecord[]> =>
    ipcRenderer.invoke('auto:run-now', id),
  dryRunAutomationSteps: (
    name: string,
    steps: AutomationPipelineStep[],
  ): Promise<AutomationDryRunResult> => ipcRenderer.invoke('auto:dry-run', name, steps),
  onAutomationChanged: (cb: (tasks: AutomationTaskRecord[]) => void): (() => void) => {
    const handler = (_e: unknown, tasks: AutomationTaskRecord[]) => cb(tasks);
    ipcRenderer.on('automation:changed', handler);
    return () => ipcRenderer.removeListener('automation:changed', handler);
  },

  // Updater & External Links
  getUpdaterState: (): Promise<UpdaterState> => ipcRenderer.invoke('updater:get-state'),
  checkForUpdates: (): Promise<UpdaterState> => ipcRenderer.invoke('updater:check'),
  downloadUpdate: (): Promise<UpdaterState> => ipcRenderer.invoke('updater:download'),
  installUpdate: (): Promise<void> => ipcRenderer.invoke('updater:install'),
  onUpdaterState: (cb: (state: UpdaterState) => void): (() => void) => {
    const handler = (_e: unknown, st: UpdaterState) => cb(st);
    ipcRenderer.on('updater:state', handler);
    return () => ipcRenderer.removeListener('updater:state', handler);
  },
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:open-external', url),
};

contextBridge.exposeInMainWorld('fdc', fdcApi);

export type FdcWindowApi = typeof fdcApi;
