import path from 'node:path';
import fs from 'node:fs';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron';
import { FdcDuckDB } from './db/duckdb-engine';
import { seedDemoUniverse } from './db/seed-demo';
import { DeepSeekAgentService } from './harness/deepseek-agent';
import { PluginRegistry } from './harness/plugin-registry';
import { SkillRegistry } from './harness/skill-registry';
import { MathScreenerEngine } from './screener/math-engine';
import { SecretStore } from './security/secret-store';
import { HITHINK_BASE_URL, ThsAccountPool } from './ths/account-pool';
import { ThsSyncService } from './ths/sync-service';
import { FdcAutoUpdater } from './updater/auto-updater';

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
  agent: DeepSeekAgentService;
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

  // First-time launch convenience: if ticker table is completely empty, auto-seed the 30-stock realistic demo universe
  // so every chart, factor screener, and AI skill works instantaneously out-of-the-box!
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
  });
  const agent = new DeepSeekAgentService({
    dataDir,
    secrets,
    plugins,
    skills,
  });
  const updater = new FdcAutoUpdater((st) => {
    mainWindow?.webContents.send('updater:state', st);
  });

  return { dataDir, secrets, db, pool, sync, math, skills, plugins, agent, updater };
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1120,
    minHeight: 700,
    title: 'FDC · 扶摇金融决策工作台',
    backgroundColor: '#1b1b1c',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#8b929e',
      height: 40,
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
  // Theme sync for Windows titleBarOverlay
  ipcMain.handle('ui:set-theme', (_e, isDark: boolean) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitleBarOverlay({
        color: isDark ? '#151517' : '#f5f7fa',
        symbolColor: isDark ? '#afb9c9' : '#4d5e72',
        height: 40,
      });
    }
    return true;
  });

  // Database & Market Explorer
  ipcMain.handle('db:stats', () => c.db.getCoverageStats());
  ipcMain.handle('db:seed-demo', async () => {
    const res = await seedDemoUniverse(c.db);
    return { ...res, stats: await c.db.getCoverageStats() };
  });
  ipcMain.handle('db:stock-detail', (_e, thscode: string, period: 'annual' | 'quarterly') =>
    c.db.getStockDetailBundle(thscode, period),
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
    // UTF-8 BOM for Excel Chinese compatibility
    fs.writeFileSync(res.filePath, '\uFEFF' + csvContent, 'utf-8');
    return { saved: true, filePath: res.filePath };
  });

  // Account Pool & Isolated QR Portal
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

  // Math Model Screener
  ipcMain.handle('math:execute', (_e, req) => c.math.execute(req));
  ipcMain.handle('math:list-models', () => c.math.listModels());
  ipcMain.handle('math:save-model', (_e, input) => {
    const saved = c.math.saveModel(input);
    return { saved, models: c.math.listModels() };
  });
  ipcMain.handle('math:delete-model', (_e, id: string) => {
    c.math.deleteModel(id);
    return { models: c.math.listModels() };
  });

  // DSH Plugins & Skills
  ipcMain.handle('harness:list-plugins', () => ({
    plugins: c.plugins.listPlugins(),
    userPluginsDir: c.plugins.getUserPluginsDir(),
  }));
  ipcMain.handle('harness:toggle-plugin', (_e, id: string, enabled: boolean) =>
    c.plugins.togglePlugin(id, enabled),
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

  // DeepSeek Official LLM & Agent Stream
  ipcMain.handle('ai:get-settings', () => c.agent.getSettings());
  ipcMain.handle('ai:update-settings', (_e, patch) => c.agent.updateSettings(patch));
  ipcMain.handle('ai:discover-models', () => c.agent.discoverModels());
  ipcMain.handle('ai:chat-turn', (_e, history, prompt, contextStockCode) =>
    c.agent.runChatTurn(history, prompt, contextStockCode, (evt) => {
      mainWindow?.webContents.send('ai:stream', evt);
    }),
  );
  ipcMain.handle('ai:abort', () => c.agent.abortCurrentRun());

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

  // Gentle non-blocking update check 4 seconds after launch when packaged
  if (app.isPackaged) {
    setTimeout(() => {
      host?.updater.checkForUpdates().catch(() => undefined);
    }, 4000);
  }

  // Automated UI smoke-test hook (only runs when FDC_SMOKE_SCREENSHOT_PATH is set)
  const smokeShotPath = process.env.FDC_SMOKE_SCREENSHOT_PATH;
  if (smokeShotPath && mainWindow) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            const img = await mainWindow.webContents.capturePage();
            fs.writeFileSync(smokeShotPath, img.toPNG());
          }
        } finally {
          host?.db.close();
          app.quit();
        }
      }, 2200);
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
    host?.db.close();
    app.quit();
  }
});
