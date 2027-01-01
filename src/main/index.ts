import path from 'node:path';
import fs from 'node:fs';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { AutomationSchedulerService } from './automation/automation-scheduler';
import { FdcDuckDB } from './db/duckdb-engine';
import { queryLimitStreakBoard } from './db/limit-streak';
import { seedDemoUniverse } from './db/seed-demo';
import { DeepSeekOfficialAccountService } from './harness/deepseek-account';
import { DeepSeekAgentService } from './harness/deepseek-agent';
import { LlmProviderRegistry } from './harness/llm-providers';
import { PluginRegistry } from './harness/plugin-registry';
import { SkillRegistry } from './harness/skill-registry';
import { PinganAiInsightService } from './pingan/ai-insight-service';
import { MathScreenerEngine } from './screener/math-engine';
import { SecretStore } from './security/secret-store';
import { HITHINK_BASE_URL, ThsAccountPool } from './ths/account-pool';
import { ThsSyncService } from './ths/sync-service';
import { FdcAutoUpdater } from './updater/auto-updater';
import { WorkspaceSessionManager } from './workspace/workspace-manager';

let mainWindow: BrowserWindow | null = null;
const isolatedPortalWindows = new Map<string, BrowserWindow>();

interface HostContainer {
  dataDir: string;
  secrets: SecretStore;
  db: FdcDuckDB;
  pool: ThsAccountPool;
  sync: ThsSyncService;
  math: MathScreenerEngine;
  skills: SkillRegistry;
  plugins: PluginRegistry;
  deepseekAccount: DeepSeekOfficialAccountService;
  llmRegistry: LlmProviderRegistry;
  agent: DeepSeekAgentService;
  workspaces: WorkspaceSessionManager;
  automation: AutomationSchedulerService;
  pingan: PinganAiInsightService;
  updater: FdcAutoUpdater;
}

let host: HostContainer | null = null;

function resolveBundledSkillsDir(): string {
  if (app.isPackaged) {
    const inApp = path.join(app.getAppPath(), 'skills');
    if (fs.existsSync(inApp)) return inApp;
    return path.join(process.resourcesPath, 'skills');
  }
  return path.resolve(__dirname, '..', 'skills');
}

async function bootstrapHost(): Promise<HostContainer> {
  const dataDir = path.join(app.getPath('userData'), 'fdc-workspace');
  fs.mkdirSync(dataDir, { recursive: true });

  const secrets = new SecretStore(dataDir, safeStorage);
  const db = await FdcDuckDB.open(dataDir);

  const initialStats = await db.getCoverageStats();
  if (initialStats.tickerCount === 0) {
    await seedDemoUniverse(db);
  }

  const pool = new ThsAccountPool(dataDir, secrets);
  const sync = new ThsSyncService(db, pool, dataDir, (evt) => {
    mainWindow?.webContents.send('sync:progress', evt);
  });
  const math = new MathScreenerEngine(db, dataDir);
  const skills = new SkillRegistry(resolveBundledSkillsDir(), dataDir);
  const plugins = new PluginRegistry({
    dataDir,
    db,
    mathEngine: math,
    pool,
    syncService: sync,
    skills,
    onExtensionsChanged: () => {
      mainWindow?.webContents.send('harness:extensions-changed');
    },
  });

  const deepseekAccount = new DeepSeekOfficialAccountService({
    dataDir,
    secrets,
    openExternalUrl: (url) => shell.openExternal(url),
    onStateChanged: (st) => {
      mainWindow?.webContents.send('deepseek-account:state', st);
    },
  });

  const llmRegistry = new LlmProviderRegistry({
    dataDir,
    secrets,
    accountService: deepseekAccount,
  });

  const agent = new DeepSeekAgentService({
    registry: llmRegistry,
    plugins,
    skills,
  });

  const workspaces = new WorkspaceSessionManager(dataDir);

  const automation = new AutomationSchedulerService({
    dataDir,
    db,
    pool,
    sync,
    math,
    agent,
    workspaces,
    onChanged: (tasks) => {
      mainWindow?.webContents.send('automation:changed', tasks);
    },
  });
  plugins.setAutomationService(automation);
  automation.startBackgroundLoop();

  const updater = new FdcAutoUpdater((st) => {
    mainWindow?.webContents.send('updater:state', st);
  });

  return {
    dataDir,
    secrets,
    db,
    pool,
    sync,
    math,
    skills,
    plugins,
    deepseekAccount,
    llmRegistry,
    agent,
    workspaces,
    automation,
    pingan: new PinganAiInsightService(db, dataDir),
    updater,
  };
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    title: 'FDC · DeepSeek Harness 风格金融决策工作台',
    backgroundColor: '#151517',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#1b1b1c',
      symbolColor: '#9ca3af',
      height: 38,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.FDC_DEV_SERVER_URL;
  if (devUrl) {
    win.loadURL(devUrl);
  } else {
    win.loadFile(path.resolve(__dirname, '..', 'dist', 'index.html'));
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  return win;
}

function openIsolatedThsAdminWindow(params: {
  accountId: string;
  label: string;
  partitionId: string;
}): { ok: boolean; partitionId: string } {
  const existing = isolatedPortalWindows.get(params.partitionId);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return { ok: true, partitionId: params.partitionId };
  }

  const portalWin = new BrowserWindow({
    width: 1120,
    height: 780,
    parent: mainWindow ?? undefined,
    title: `【独立隔离会话 · ${params.label}】同花顺扶摇 API Key 扫码签发后台（多账号互不串号）`,
    autoHideMenuBar: true,
    webPreferences: {
      partition: params.partitionId,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  portalWin.loadURL(`${HITHINK_BASE_URL}/admin/`);
  portalWin.on('page-title-updated', (e) => {
    e.preventDefault();
  });
  portalWin.on('closed', () => {
    isolatedPortalWindows.delete(params.partitionId);
  });

  isolatedPortalWindows.set(params.partitionId, portalWin);
  return { ok: true, partitionId: params.partitionId };
}

function registerIpcHandlers(c: HostContainer): void {
  ipcMain.handle('ui:set-theme', (_e, isDark: boolean) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitleBarOverlay({
        color: isDark ? '#1b1b1c' : '#ffffff',
        symbolColor: isDark ? '#a5b0c0' : '#4d5e72',
        height: 38,
      });
    }
    return true;
  });
  ipcMain.handle('app:quit', () => app.quit());
  ipcMain.handle('app:open-config-dir', () => shell.openPath(c.dataDir));

  // Database & Market Explorer
  ipcMain.handle('db:stats', () => c.db.getCoverageStats());
  ipcMain.handle('db:seed-demo', async () => {
    const res = await seedDemoUniverse(c.db);
    return { ...res, stats: await c.db.getCoverageStats() };
  });
  ipcMain.handle(
    'db:stock-detail',
    (
      _e,
      thscode: string,
      period: 'annual' | 'quarterly',
      adjust: 'forward' | 'none' | 'backward' = 'forward',
      maxBars = 3000,
    ) => c.db.getStockDetailBundle(thscode, period, adjust, maxBars),
  );
  ipcMain.handle('db:toggle-watchlist', (_e, thscode: string, forceState?: boolean) =>
    c.db.toggleWatchlist(thscode, forceState),
  );
  ipcMain.handle('db:batch-watchlist', (_e, thscodes: string[]) =>
    c.db.addBatchToWatchlist(thscodes),
  );
  ipcMain.handle('db:export-csv', async (_e, csvContent: string, defaultName: string) => {
    const res = await dialog.showSaveDialog(mainWindow!, {
      title: '导出筛选结果为 CSV',
      defaultPath: defaultName || `fdc-screener-${Date.now()}.csv`,
      filters: [{ name: 'CSV 表格', extensions: ['csv'] }],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    fs.writeFileSync(res.filePath, '\uFEFF' + csvContent, 'utf-8');
    return { saved: true, filePath: res.filePath };
  });

  ipcMain.handle('db:limit-streak-board', (_e, daysAgo?: number) =>
    queryLimitStreakBoard(c.db, daysAgo),
  );

  // Ping An Securities AI Insight (explicit user action only)
  ipcMain.handle('pingan:get-cached', (_e, thscodes: string[]) => c.pingan.getCached(thscodes));
  ipcMain.handle('pingan:fetch', (_e, thscodes: string[]) => c.pingan.fetch(thscodes));
  ipcMain.handle('pingan:remove', (_e, thscodes: string[]) => c.pingan.remove(thscodes));

  // HiThink Account Pool & Isolated QR Portal
  ipcMain.handle('ths:list-accounts', () => ({
    accounts: c.pool.listAccounts(),
    summary: c.pool.getSummary(),
  }));
  ipcMain.handle('ths:add-account', (_e, input) => {
    const created = c.pool.addAccount(input);
    return { created, accounts: c.pool.listAccounts(), summary: c.pool.getSummary() };
  });
  ipcMain.handle('ths:batch-import', (_e, rawText: string, defaultQps?: number) => {
    const imported = c.pool.batchImportKeys(rawText, defaultQps);
    return { count: imported.length, accounts: c.pool.listAccounts(), summary: c.pool.getSummary() };
  });
  ipcMain.handle('ths:update-account', (_e, id: string, patch) => {
    const updated = c.pool.updateAccount(id, patch);
    return { updated, accounts: c.pool.listAccounts(), summary: c.pool.getSummary() };
  });
  ipcMain.handle('ths:remove-account', (_e, id: string) => {
    c.pool.removeAccount(id);
    return { accounts: c.pool.listAccounts(), summary: c.pool.getSummary() };
  });
  ipcMain.handle('ths:check-account', async (_e, id: string) => {
    const account = await c.pool.checkAccountHealth(id);
    return { account, accounts: c.pool.listAccounts(), summary: c.pool.getSummary() };
  });
  ipcMain.handle('ths:check-all', async () => {
    const accounts = await c.pool.checkAllAccounts();
    return { accounts, summary: c.pool.getSummary() };
  });
  ipcMain.handle('ths:open-portal', (_e, params) => openIsolatedThsAdminWindow(params));

  // Concurrent Data Sync
  ipcMain.handle('sync:status', () => c.sync.getActiveJob());
  ipcMain.handle('sync:start', (_e, kind, options) => c.sync.startTask(kind, options));
  ipcMain.handle('sync:cancel', () => c.sync.cancelActiveJob());

  // Math Model Screener & Multi-Model Set Algebra
  ipcMain.handle('math:execute', (_e, req) => c.math.execute(req));
  ipcMain.handle('math:execute-set-op', (_e, req) => c.math.executeSetOperation(req));
  ipcMain.handle('math:list-models', () => c.math.listModels());
  ipcMain.handle('math:save-model', (_e, input) => {
    const saved = c.math.saveModel(input);
    return { saved, models: c.math.listModels() };
  });
  ipcMain.handle('math:update-model-meta', (_e, id: string, patch) => {
    const updated = c.math.updateModelMeta(id, patch);
    return { updated, models: c.math.listModels() };
  });
  ipcMain.handle('math:duplicate-model', (_e, id: string, customName?: string) => {
    const duplicated = c.math.duplicateModel(id, customName);
    return { duplicated, models: c.math.listModels() };
  });
  ipcMain.handle('math:delete-model', (_e, id: string) => {
    c.math.deleteModel(id);
    return { models: c.math.listModels() };
  });
  ipcMain.handle('math:list-combinations', () => c.math.listCombinations());
  ipcMain.handle('math:save-combination', (_e, input) => {
    const saved = c.math.saveCombination(input);
    return { saved, combinations: c.math.listCombinations() };
  });
  ipcMain.handle('math:delete-combination', (_e, id: string) => {
    c.math.deleteCombination(id);
    return { combinations: c.math.listCombinations() };
  });

  // DSH Plugins & Skills
  ipcMain.handle('harness:list-plugins', () => ({
    plugins: c.plugins.listPlugins(),
    userPluginsDir: c.plugins.getUserPluginsDir(),
  }));
  ipcMain.handle('harness:toggle-plugin', (_e, id: string, enabled: boolean) =>
    c.plugins.togglePlugin(id, enabled),
  );
  ipcMain.handle('harness:delete-plugin', (_e, id: string) =>
    c.plugins.deleteCustomPlugin(id),
  );
  ipcMain.handle('harness:run-plugin-board', (_e, id: string) =>
    c.plugins.runPluginBoardQuery(id),
  );
  ipcMain.handle('harness:invoke-tool', (_e, toolName: string, args?: Record<string, any>) =>
    c.plugins.invokeTool(toolName, args || {}, {}),
  );
  ipcMain.handle('harness:list-skills', () => ({
    skills: c.skills.listSummaries(),
    userSkillsDir: c.skills.getUserSkillsDir(),
  }));
  ipcMain.handle('harness:get-skill', (_e, name: string) => c.skills.getSkill(name));
  ipcMain.handle('harness:toggle-skill', (_e, name: string, enabled: boolean) =>
    c.skills.toggleSkill(name, enabled),
  );
  ipcMain.handle('harness:save-skill', (_e, input) => {
    const detail = c.skills.saveSkill(input);
    return { detail, skills: c.skills.listSummaries() };
  });
  ipcMain.handle('harness:delete-skill', (_e, name: string) => {
    c.skills.deleteCustomSkill(name);
    return { skills: c.skills.listSummaries() };
  });
  ipcMain.handle('harness:open-folder', (_e, targetPath: string) => shell.openPath(targetPath));

  // DeepSeek Official Account OAuth & Balance
  ipcMain.handle('deepseek-account:get-state', () => c.deepseekAccount.getState());
  ipcMain.handle('deepseek-account:refresh', () => c.deepseekAccount.refreshDetails());
  ipcMain.handle('deepseek-account:sign-in', () => c.deepseekAccount.startSignIn());
  ipcMain.handle('deepseek-account:cancel-sign-in', () => c.deepseekAccount.cancelSignIn());
  ipcMain.handle('deepseek-account:sign-out', () => c.deepseekAccount.signOut());

  // Multi-Provider LLM Registry
  ipcMain.handle('llm:get-registry', () => c.llmRegistry.getSnapshot());
  ipcMain.handle('llm:select-route', (_e, providerId: string, modelId?: string, thinking?: boolean) =>
    c.llmRegistry.selectActiveRoute(providerId, modelId, thinking),
  );
  ipcMain.handle('llm:upsert-provider', (_e, input) => c.llmRegistry.upsertProvider(input));
  ipcMain.handle('llm:remove-provider', (_e, id: string) => c.llmRegistry.removeProvider(id));

  // AI Agent Chat & Legacy Compat
  ipcMain.handle('ai:get-settings', () => c.agent.getSettings());
  ipcMain.handle('ai:update-settings', (_e, patch) => c.agent.updateSettings(patch));
  ipcMain.handle('ai:discover-models', (_e, providerId?: string) =>
    c.agent.discoverModels(providerId),
  );
  ipcMain.handle(
    'ai:chat-turn',
    (_e, history, prompt, contextStockCode, turnOptions) =>
      c.agent.runChatTurn(
        history,
        prompt,
        contextStockCode,
        (evt) => {
          mainWindow?.webContents.send('ai:stream', evt);
        },
        turnOptions || {},
      ),
  );
  ipcMain.handle('ai:abort', () => c.agent.abortCurrentRun());

  // Workspaces (Folders) & Persistent Mounted Sessions
  ipcMain.handle('ws:list', () => c.workspaces.listSnapshot());
  ipcMain.handle('ws:create', (_e, input) => {
    const created = c.workspaces.createWorkspace(input);
    return { created, ...c.workspaces.listSnapshot() };
  });
  ipcMain.handle('ws:pick-directory', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: '选择要挂载为工作区的本地文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return { picked: false };
    const pickedPath = res.filePaths[0];
    const name = path.basename(pickedPath) || '本地工作目录';
    const created = c.workspaces.createWorkspace({ name, customPath: pickedPath });
    return { picked: true, created, ...c.workspaces.listSnapshot() };
  });
  ipcMain.handle('ws:update', (_e, id: string, patch) => {
    c.workspaces.updateWorkspace(id, patch);
    return c.workspaces.listSnapshot();
  });
  ipcMain.handle('ws:delete', (_e, id: string) => {
    c.workspaces.deleteWorkspace(id);
    return c.workspaces.listSnapshot();
  });
  ipcMain.handle('ws:create-session', (_e, input) => {
    const session = c.workspaces.createSession(input);
    return { session, ...c.workspaces.listSnapshot() };
  });
  ipcMain.handle('ws:get-session', (_e, sessionId: string) => c.workspaces.getSession(sessionId));
  ipcMain.handle('ws:save-session-messages', (_e, sessionId: string, messages, focusStock) => {
    const session = c.workspaces.saveSessionMessages(sessionId, messages, focusStock);
    return { session, ...c.workspaces.listSnapshot() };
  });
  ipcMain.handle('ws:update-session-meta', (_e, sessionId: string, patch) => {
    c.workspaces.updateSessionMeta(sessionId, patch);
    return c.workspaces.listSnapshot();
  });
  ipcMain.handle('ws:delete-session', (_e, sessionId: string) => {
    c.workspaces.deleteSession(sessionId);
    return c.workspaces.listSnapshot();
  });

  // Automation / Scheduled Tasks
  ipcMain.handle('auto:list', () => c.automation.listTasks());
  ipcMain.handle('auto:upsert', (_e, input) => c.automation.upsertTask(input));
  ipcMain.handle('auto:toggle', (_e, id: string, enabled: boolean) =>
    c.automation.toggleTask(id, enabled),
  );
  ipcMain.handle('auto:delete', (_e, id: string) => c.automation.deleteTask(id));
  ipcMain.handle('auto:run-now', (_e, id: string) => c.automation.runTaskNow(id));
  ipcMain.handle('auto:dry-run', async (_e, name: string, steps) => {
    const { finalRows: _rows, ...rest } = await c.automation.executePipelineSteps(name, steps, {
      dryRun: true,
    });
    return rest;
  });

  // GitHub Auto-Updater
  ipcMain.handle('updater:get-state', () => c.updater.getState());
  ipcMain.handle('updater:check', () => c.updater.checkForUpdates());
  ipcMain.handle('updater:download', () => c.updater.downloadUpdate());
  ipcMain.handle('updater:install', () => c.updater.quitAndInstall());
  ipcMain.handle('shell:open-external', (_e, url: string) => shell.openExternal(url));
}

app.whenReady().then(async () => {
  host = await bootstrapHost();
  registerIpcHandlers(host);
  mainWindow = createMainWindow();

  if (host.deepseekAccount.getState().signedIn) {
    void host.deepseekAccount.refreshDetails().catch(() => undefined);
  }

  if (app.isPackaged) {
    setTimeout(() => {
      host?.updater.checkForUpdates().catch(() => undefined);
    }, 4000);
  }

  const smokeShotPath = process.env.FDC_SMOKE_SCREENSHOT_PATH;
  if (smokeShotPath && mainWindow) {
    const openSettingsInSmoke = process.env.FDC_SMOKE_OPEN_SETTINGS === '1';
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          if (openSettingsInSmoke && mainWindow && !mainWindow.isDestroyed()) {
            await mainWindow.webContents.executeJavaScript(
              `document.querySelector('[data-fdc-open-settings]')?.click()`,
            );
            await new Promise((r) => setTimeout(r, 500));
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            const img = await mainWindow.webContents.capturePage();
            fs.writeFileSync(smokeShotPath, img.toPNG());
          }
        } finally {
          host?.automation.stopBackgroundLoop();
          host?.db.close();
          app.quit();
        }
      }, 2000);
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    host?.automation.stopBackgroundLoop();
    host?.db.close();
    app.quit();
  }
});
