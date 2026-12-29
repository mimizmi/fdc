import { contextBridge, ipcRenderer } from 'electron';
import type {
  DeepSeekSettings,
  FdcPluginManifest,
  FdcSkillDetail,
  FdcSkillSummary,
  MathScreenerRequest,
  MathScreenerResponse,
  SavedMathModel,
  StockDetailBundle,
  SyncProgressEvent,
  SyncTaskKind,
  ThsAccountView,
  ThsPoolSummary,
  UpdaterState,
  DbCoverageStats,
  AiChatMessage,
} from '../shared/types';
import type { AiStreamEvent } from '../main/harness/deepseek-agent';

export const fdcApi = {
  setTheme: (isDark: boolean): Promise<boolean> => ipcRenderer.invoke('ui:set-theme', isDark),

  // Database & Explorer
  getDbStats: (): Promise<DbCoverageStats> => ipcRenderer.invoke('db:stats'),
  seedDemoData: (): Promise<{ stocks: number; bars: number; stats: DbCoverageStats }> =>
    ipcRenderer.invoke('db:seed-demo'),
  getStockDetail: (
    thscode: string,
    period: 'annual' | 'quarterly' = 'quarterly',
  ): Promise<StockDetailBundle> => ipcRenderer.invoke('db:stock-detail', thscode, period),
  toggleWatchlist: (thscode: string, forceState?: boolean): Promise<boolean> =>
    ipcRenderer.invoke('db:toggle-watchlist', thscode, forceState),
  batchWatchlist: (thscodes: string[]): Promise<number> =>
    ipcRenderer.invoke('db:batch-watchlist', thscodes),
  exportCsv: (
    csvContent: string,
    defaultName: string,
  ): Promise<{ saved: boolean; filePath?: string }> =>
    ipcRenderer.invoke('db:export-csv', csvContent, defaultName),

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

  // Math Screener
  executeMathScreener: (req: MathScreenerRequest): Promise<MathScreenerResponse> =>
    ipcRenderer.invoke('math:execute', req),
  listMathModels: (): Promise<SavedMathModel[]> => ipcRenderer.invoke('math:list-models'),
  saveMathModel: (input: {
    id?: string;
    name: string;
    description?: string;
    category?: SavedMathModel['category'];
    request: MathScreenerRequest;
  }): Promise<{ saved: SavedMathModel; models: SavedMathModel[] }> =>
    ipcRenderer.invoke('math:save-model', input),
  deleteMathModel: (id: string): Promise<{ models: SavedMathModel[] }> =>
    ipcRenderer.invoke('math:delete-model', id),

  // DSH Plugins & Skills
  listPlugins: (): Promise<{ plugins: FdcPluginManifest[]; userPluginsDir: string }> =>
    ipcRenderer.invoke('harness:list-plugins'),
  togglePlugin: (id: string, enabled: boolean): Promise<FdcPluginManifest[]> =>
    ipcRenderer.invoke('harness:toggle-plugin', id, enabled),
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

  // DeepSeek Official LLM & Agent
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
  discoverAiModels: (): Promise<{ ok: boolean; models: string[]; error?: string }> =>
    ipcRenderer.invoke('ai:discover-models'),
  runAiChatTurn: (
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    prompt: string,
    contextStockCode: string | null,
  ): Promise<AiChatMessage> =>
    ipcRenderer.invoke('ai:chat-turn', history, prompt, contextStockCode),
  abortAiChat: (): Promise<boolean> => ipcRenderer.invoke('ai:abort'),
  onAiStream: (cb: (evt: AiStreamEvent) => void): (() => void) => {
    const handler = (_e: unknown, evt: AiStreamEvent) => cb(evt);
    ipcRenderer.on('ai:stream', handler);
    return () => ipcRenderer.removeListener('ai:stream', handler);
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
