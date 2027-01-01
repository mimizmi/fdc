import React, { useCallback, useEffect, useState } from 'react';
import {
  Compass,
  Calculator,
  MessageSquare,
  Clock,
  Blocks,
  Plus,
  X,
  PanelRight,
  Activity,
  LayoutDashboard,
} from 'lucide-react';
import type {
  DbCoverageStats,
  DeepSeekAccountState,
  FdcPluginManifest,
  SyncProgressEvent,
  ThsAccountView,
  ThsPoolSummary,
  UpdaterState,
  WorkspaceFolder,
  WorkspaceSessionSummary,
} from '../shared/types';
import { FishLogo } from './components/DshBrandLogo';
import { DshLeftSidebar } from './components/DshLeftSidebar';
import { DshSettingsModal, type SettingsSectionId } from './components/DshSettingsModal';
import { StockDetailDrawer } from './components/StockDetailDrawer';
import { AutomationTasksView } from './views/AutomationTasksView';
import { DualScreenerView } from './views/DualScreenerView';
import { MarketExplorerView } from './views/MarketExplorerView';
import { PluginBoardView } from './views/PluginBoardView';
import { PluginsSkillsView } from './views/PluginsSkillsView';
import { WorkspaceSessionView } from './views/WorkspaceSessionView';

export type CenterTabKind =
  | 'explorer'
  | 'screener'
  | 'session'
  | 'plugins'
  | 'automation'
  | 'plugin-board';

export interface CenterTabItem {
  id: string;
  kind: CenterTabKind;
  title: string;
  sessionId?: string;
  workspaceId?: string;
  pluginId?: string;
  initialFormula?: string | null;
  initialPrompt?: string | null;
  filterCodes?: string[] | null;
  filterLabel?: string | null;
}

export const App: React.FC = () => {
  // Layout & Theme
  const [isDark, setIsDark] = useState(true);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightSidebarOpen, setRightSidebarOpen] = useState(true);
  const [selectedStock, setSelectedStock] = useState<string | null>('600519.SH');

  // Floating Settings Modal
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>('account');

  // Browser-style Center Tabs
  const [tabs, setTabs] = useState<CenterTabItem[]>([
    { id: 'tab-explorer-1', kind: 'explorer', title: '市场观察与研究' },
    { id: 'tab-screener-1', kind: 'screener', title: '选股工作台' },
  ]);
  const [activeTabId, setActiveTabId] = useState<string>('tab-explorer-1');
  const [showNewTabMenu, setShowNewTabMenu] = useState(false);

  // Host Data Snapshots
  const [workspaces, setWorkspaces] = useState<WorkspaceFolder[]>([]);
  const [sessions, setSessions] = useState<WorkspaceSessionSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [customBoardPlugins, setCustomBoardPlugins] = useState<FdcPluginManifest[]>([]);
  const [deepseekAccount, setDeepSeekAccount] = useState<DeepSeekAccountState | null>(null);
  const [dbStats, setDbStats] = useState<DbCoverageStats | null>(null);
  const [thsAccounts, setThsAccounts] = useState<ThsAccountView[]>([]);
  const [thsSummary, setThsSummary] = useState<ThsPoolSummary | null>(null);
  const [activeSyncJob, setActiveSyncJob] = useState<SyncProgressEvent | null>(null);
  const [updaterState, setUpdaterState] = useState<UpdaterState | null>(null);
  const [refreshCounter, setRefreshCounter] = useState(0);

  const refreshWorkspaces = useCallback(async () => {
    const snap = await window.fdc.listWorkspaces();
    setWorkspaces(snap.workspaces);
    setSessions(snap.sessions);
    setActiveWorkspaceId((prev) => {
      if (prev && snap.workspaces.some((w) => w.id === prev)) return prev;
      return snap.workspaces[0]?.id ?? null;
    });
  }, []);

  const refreshCustomPlugins = useCallback(async () => {
    const pRes = await window.fdc.listPlugins();
    setCustomBoardPlugins(pRes.plugins.filter((p) => p.enabled && Boolean(p.board)));
  }, []);

  const refreshThsAccounts = useCallback(async () => {
    const accRes = await window.fdc.listAccounts();
    setThsAccounts(accRes.accounts);
    setThsSummary(accRes.summary);
  }, []);

  const refreshGlobalStats = useCallback(async () => {
    void window.fdc.getDbStats().then(setDbStats);
    const [accRes, upSt, dsAcc] = await Promise.all([
      window.fdc.listAccounts(),
      window.fdc.getUpdaterState(),
      window.fdc.getDeepSeekAccountState(),
    ]);
    setThsAccounts(accRes.accounts);
    setThsSummary(accRes.summary);
    setUpdaterState(upSt);
    setDeepSeekAccount(dsAcc);
    setRefreshCounter((c) => c + 1);
  }, []);

  useEffect(() => {
    void refreshGlobalStats();
    void refreshWorkspaces();
    void refreshCustomPlugins();

    const unsubSync = window.fdc.onSyncProgress((evt) => {
      setActiveSyncJob(evt);
      if (evt.status === 'completed') {
        void refreshGlobalStats();
      }
    });
    const unsubUpdater = window.fdc.onUpdaterState(setUpdaterState);
    const unsubDsAccount = window.fdc.onDeepSeekAccountState(setDeepSeekAccount);
    const unsubExt = window.fdc.onExtensionsChanged(() => {
      void refreshCustomPlugins();
    });

    return () => {
      unsubSync();
      unsubUpdater();
      unsubDsAccount();
      unsubExt();
    };
  }, [refreshGlobalStats, refreshWorkspaces, refreshCustomPlugins]);

  useEffect(() => {
    if (isDark) {
      document.body.setAttribute('data-ds-dark-theme', 'true');
    } else {
      document.body.removeAttribute('data-ds-dark-theme');
    }
    window.fdc.setTheme(isDark).catch(() => undefined);
  }, [isDark]);

  // Keep open session tab titles synced with persisted session summaries
  useEffect(() => {
    if (sessions.length === 0) return;
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.kind !== 'session' || !tab.sessionId) return tab;
        const found = sessions.find((s) => s.id === tab.sessionId);
        return found && found.title !== tab.title ? { ...tab, title: found.title } : tab;
      }),
    );
  }, [sessions]);

  const openSettings = (sec: SettingsSectionId = 'account') => {
    setSettingsSection(sec);
    setSettingsOpen(true);
  };

  const handleSelectStock = (thscode: string) => {
    setSelectedStock(thscode);
    setRightSidebarOpen(true);
  };

  // ==================== Browser-Style Multi-Tab Operations ====================

  const addNewTab = (
    kind: 'explorer' | 'screener',
    initialFormula?: string | null,
    filterCodes?: string[] | null,
    filterLabel?: string | null,
  ) => {
    const count = tabs.filter((t) => t.kind === kind).length + 1;
    const baseTitle = kind === 'explorer' ? '市场观察与研究' : '选股工作台';
    const id = `tab-${kind}-${Date.now()}`;
    const customTitle =
      kind === 'explorer' && filterCodes && filterCodes.length > 0
        ? `观察 · ${(filterLabel || 'AI选股池').slice(0, 14)}`
        : count > 1
          ? `${baseTitle} #${count}`
          : baseTitle;
    const newTab: CenterTabItem = {
      id,
      kind,
      title: customTitle,
      initialFormula: initialFormula ?? null,
      filterCodes: filterCodes ?? null,
      filterLabel: filterLabel ?? null,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(id);
    setShowNewTabMenu(false);
  };

  const handleOpenExplorerWithCodes = (codes: string[], label: string) => {
    if (!codes.length) return;
    addNewTab('explorer', null, codes, label);
    if (codes[0]) handleSelectStock(codes[0]);
  };

  const handleOpenPluginBoardTab = (pluginId: string, title?: string) => {
    const existing = tabs.find((t) => t.kind === 'plugin-board' && t.pluginId === pluginId);
    if (existing) {
      setActiveTabId(existing.id);
      setShowNewTabMenu(false);
      return;
    }
    const id = `tab-board-${pluginId}-${Date.now()}`;
    setTabs((prev) => [
      ...prev,
      {
        id,
        kind: 'plugin-board',
        title: title || '插件看板',
        pluginId,
      },
    ]);
    setActiveTabId(id);
    setShowNewTabMenu(false);
  };

  const openOrFocusSingletonTab = (kind: 'plugins' | 'automation') => {
    const existing = tabs.find((t) => t.kind === kind);
    if (existing) {
      setActiveTabId(existing.id);
      setShowNewTabMenu(false);
      return;
    }
    const id = `tab-${kind}-${Date.now()}`;
    const title = kind === 'plugins' ? '插件与 Skills' : '自动化任务';
    setTabs((prev) => [...prev, { id, kind, title }]);
    setActiveTabId(id);
    setShowNewTabMenu(false);
  };

  const handleOpenSpecialTab = (kind: 'explorer' | 'screener' | 'plugins' | 'automation') => {
    if (kind === 'plugins' || kind === 'automation') {
      openOrFocusSingletonTab(kind);
    } else {
      addNewTab(kind);
    }
  };

  const handleCreateAndOpenSession = async (
    workspaceId?: string,
    initialPrompt?: string | null,
  ) => {
    const targetWsId = workspaceId || activeWorkspaceId || workspaces[0]?.id;
    const res = await window.fdc.createWorkspaceSession({
      workspaceId: targetWsId,
      focusStock: selectedStock,
    });
    setWorkspaces(res.workspaces);
    setSessions(res.sessions);
    if (targetWsId) setActiveWorkspaceId(targetWsId);

    const tabId = `tab-sess-${res.session.id}`;
    const newTab: CenterTabItem = {
      id: tabId,
      kind: 'session',
      title: res.session.title,
      sessionId: res.session.id,
      workspaceId: res.session.workspaceId,
      initialPrompt: initialPrompt ?? null,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(tabId);
    setShowNewTabMenu(false);
  };

  const handleOpenExistingSessionTab = (sessionId: string) => {
    const existingTab = tabs.find((t) => t.kind === 'session' && t.sessionId === sessionId);
    if (existingTab) {
      setActiveTabId(existingTab.id);
      if (existingTab.workspaceId) setActiveWorkspaceId(existingTab.workspaceId);
      return;
    }
    const summary = sessions.find((s) => s.id === sessionId);
    const tabId = `tab-sess-${sessionId}`;
    setTabs((prev) => [
      ...prev,
      {
        id: tabId,
        kind: 'session',
        title: summary?.title || '投研会话',
        sessionId,
        workspaceId: summary?.workspaceId,
      },
    ]);
    setActiveTabId(tabId);
    if (summary?.workspaceId) setActiveWorkspaceId(summary.workspaceId);
  };

  const closeTab = (e: React.MouseEvent, tabId: string) => {
    e.stopPropagation();
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tabId);
      const next = prev.filter((t) => t.id !== tabId);
      if (activeTabId === tabId) {
        const fallback = next[Math.min(idx, next.length - 1)];
        setActiveTabId(fallback?.id ?? '');
      }
      return next;
    });
  };

  // ==================== Workspace CRUD Callbacks ====================

  const handleCreateWorkspace = async (name: string) => {
    const res = await window.fdc.createWorkspace({ name });
    setWorkspaces(res.workspaces);
    setSessions(res.sessions);
    setActiveWorkspaceId(res.created.id);
  };

  const handlePickLocalWorkspace = async () => {
    const res = await window.fdc.pickWorkspaceDirectory();
    if (res.picked && res.workspaces && res.sessions && res.created) {
      setWorkspaces(res.workspaces);
      setSessions(res.sessions);
      setActiveWorkspaceId(res.created.id);
    }
  };

  const handleToggleWorkspaceExpand = async (ws: WorkspaceFolder) => {
    setActiveWorkspaceId(ws.id);
    const res = await window.fdc.updateWorkspace(ws.id, { expanded: !ws.expanded });
    setWorkspaces(res.workspaces);
  };

  const handleRenameWorkspace = async (id: string, name: string) => {
    const res = await window.fdc.updateWorkspace(id, { name });
    setWorkspaces(res.workspaces);
  };

  const handleDeleteWorkspace = async (id: string) => {
    const res = await window.fdc.deleteWorkspace(id);
    setWorkspaces(res.workspaces);
    setSessions(res.sessions);
    setTabs((prev) => prev.filter((t) => t.workspaceId !== id));
  };

  const handleRenameSession = async (id: string, title: string) => {
    const res = await window.fdc.updateWorkspaceSessionMeta(id, { title });
    setSessions(res.sessions);
  };

  const handleTogglePinSession = async (id: string, pinned: boolean) => {
    const res = await window.fdc.updateWorkspaceSessionMeta(id, { pinned });
    setSessions(res.sessions);
  };

  const handleDeleteSession = async (id: string) => {
    const res = await window.fdc.deleteWorkspaceSession(id);
    setSessions(res.sessions);
    setTabs((prev) => {
      const next = prev.filter((t) => t.sessionId !== id);
      if (!next.some((t) => t.id === activeTabId)) {
        setActiveTabId(next[0]?.id ?? '');
      }
      return next;
    });
  };

  const handleAskAiWithSkillFromDrawer = (
    thscode: string,
    skillCmd: string,
    stockName: string,
  ) => {
    setSelectedStock(thscode);
    void handleCreateAndOpenSession(
      activeWorkspaceId || undefined,
      `${skillCmd} 请对 ${stockName} (${thscode}) 进行深度分析与数据核验`,
    );
  };

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;
  const activeSessionId = activeTab?.kind === 'session' ? activeTab.sessionId ?? null : null;

  const tabIcon = (kind: CenterTabKind) => {
    switch (kind) {
      case 'explorer':
        return <Compass size={13} className="text-[var(--dsw-brand)] shrink-0" />;
      case 'screener':
        return <Calculator size={13} className="text-emerald-400 shrink-0" />;
      case 'session':
        return <MessageSquare size={13} className="text-sky-400 shrink-0" />;
      case 'plugins':
        return <Blocks size={13} className="text-purple-400 shrink-0" />;
      case 'plugin-board':
        return <LayoutDashboard size={13} className="text-purple-400 shrink-0" />;
      case 'automation':
        return <Clock size={13} className="text-amber-400 shrink-0" />;
    }
  };

  return (
    <div className="w-full h-full flex overflow-hidden bg-[var(--dsw-bg-base)] text-[var(--dsw-label-primary)]">
      {/* ==================== 1. DSH THREE-SECTION LEFT SIDEBAR ==================== */}
      <DshLeftSidebar
        collapsed={leftCollapsed}
        onToggleCollapse={() => setLeftCollapsed((c) => !c)}
        workspaces={workspaces}
        sessions={sessions}
        activeSessionId={activeSessionId}
        activeWorkspaceId={activeWorkspaceId}
        deepseekAccount={deepseekAccount}
        updaterState={updaterState}
        isDark={isDark}
        onToggleTheme={() => setIsDark((d) => !d)}
        onNewSession={(wsId) => void handleCreateAndOpenSession(wsId)}
        onOpenSessionTab={handleOpenExistingSessionTab}
        onOpenSpecialTab={handleOpenSpecialTab}
        customBoardPlugins={customBoardPlugins}
        onOpenPluginBoardTab={handleOpenPluginBoardTab}
        onOpenSettings={openSettings}
        onCreateWorkspace={handleCreateWorkspace}
        onPickLocalWorkspace={handlePickLocalWorkspace}
        onToggleWorkspaceExpand={handleToggleWorkspaceExpand}
        onRenameWorkspace={handleRenameWorkspace}
        onDeleteWorkspace={handleDeleteWorkspace}
        onRenameSession={handleRenameSession}
        onTogglePinSession={handleTogglePinSession}
        onDeleteSession={handleDeleteSession}
        onSeedDemoData={async () => {
          await window.fdc.seedDemoData();
          await refreshGlobalStats();
        }}
      />

      {/* ==================== 2. CENTER BROWSER-TAB WORKSPACE + RIGHT TOGGLEABLE SIDEBAR ==================== */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* DSH DockKit Browser-Style Top Tab Bar */}
        <header className="h-[38px] pl-2 pr-[142px] border-b border-[var(--dsw-border)] bg-[var(--dsw-bg-sidebar)]/55 flex items-center justify-between gap-2 shrink-0 app-drag select-none">
          <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar py-1 app-no-drag">
            {tabs.map((tab) => {
              const isActive = activeTab?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  onClick={() => {
                    setActiveTabId(tab.id);
                    if (tab.workspaceId) setActiveWorkspaceId(tab.workspaceId);
                  }}
                  className={`group flex items-center gap-1.5 h-[28px] pl-2.5 pr-1.5 rounded-lg text-xs cursor-pointer transition max-w-[205px] shrink-0 border ${
                    isActive
                      ? 'bg-[var(--dsw-bg-layer-3)] border-[var(--dsw-border-strong)] text-[var(--dsw-label-primary)] font-medium shadow-xs'
                      : 'border-transparent text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)]'
                  }`}
                >
                  {tabIcon(tab.kind)}
                  <span className="truncate">{tab.title}</span>
                  <button
                    onClick={(e) => closeTab(e, tab.id)}
                    className={`p-0.5 rounded hover:bg-[var(--dsw-bg-hover)] cursor-pointer ${
                      isActive ? 'opacity-80 hover:opacity-100' : 'opacity-0 group-hover:opacity-80'
                    }`}
                    title="关闭标签页"
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}

            <div className="relative shrink-0">
              <button
                onClick={() => setShowNewTabMenu((v) => !v)}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)] cursor-pointer"
                title="新建标签页（市场观察 / 选股工作台 / 工作区会话 / 插件看板）"
              >
                <Plus size={15} />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 app-no-drag">
            {activeSyncJob?.status === 'running' && (
              <button
                onClick={() => openSettings('ths-pool')}
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] text-[11.5px] cursor-pointer"
              >
                <Activity size={11} className="animate-pulse" />
                <span>同步中 {activeSyncJob.percent}%</span>
              </button>
            )}

            <button
              onClick={() => {
                if (!selectedStock) setSelectedStock('600519.SH');
                setRightSidebarOpen((v) => !v);
              }}
              className={`h-7 px-2 rounded-lg flex items-center gap-1.5 text-xs cursor-pointer border transition ${
                rightSidebarOpen && selectedStock
                  ? 'bg-[var(--dsw-bg-layer-3)] border-[var(--dsw-border-strong)] text-[var(--dsw-label-primary)]'
                  : 'border-transparent text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)]'
              }`}
              title={rightSidebarOpen ? '收起最右侧个股深研侧边栏' : '展开最右侧个股深研侧边栏'}
            >
              <PanelRight size={15} />
              {selectedStock && <span className="font-mono text-[11px]">{selectedStock}</span>}
            </button>
          </div>
        </header>

        {/* New Tab Dropdown Overlay */}
        {showNewTabMenu && (
          <div
            className="fixed inset-0 z-40"
            onMouseDown={() => setShowNewTabMenu(false)}
          >
            <div
              onMouseDown={(e) => e.stopPropagation()}
              style={{ left: leftCollapsed ? 70 : 276, top: 42 }}
              className="fixed w-64 rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl p-1.5 text-xs space-y-0.5"
            >
              <div className="px-2.5 py-1 text-[11px] text-[var(--dsw-label-tertiary)]">
                新建工作台标签页
              </div>
              <button
                onClick={() => addNewTab('explorer')}
                className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2.5 cursor-pointer"
              >
                <Compass size={14} className="text-[var(--dsw-brand)]" />
                <div>
                  <div className="font-medium">市场观察与研究</div>
                  <div className="text-[11px] text-[var(--dsw-label-tertiary)]">
                    全维行情、估值与三表截面浏览
                  </div>
                </div>
              </button>

              <button
                onClick={() => addNewTab('screener')}
                className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2.5 cursor-pointer"
              >
                <Calculator size={14} className="text-emerald-400" />
                <div>
                  <div className="font-medium">选股工作台</div>
                  <div className="text-[11px] text-[var(--dsw-label-tertiary)]">
                    无 AI 数学公式 + AI 实时联动选股
                  </div>
                </div>
              </button>

              <button
                onClick={() => void handleCreateAndOpenSession()}
                className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2.5 cursor-pointer"
              >
                <MessageSquare size={14} className="text-sky-400" />
                <div>
                  <div className="font-medium">新建工作区 AI 会话</div>
                  <div className="text-[11px] text-[var(--dsw-label-tertiary)]">
                    持久化投研对话与自然语言构建扩展
                  </div>
                </div>
              </button>

              {customBoardPlugins.length > 0 && (
                <>
                  <div className="my-1 border-t border-[var(--dsw-border)]" />
                  <div className="px-2.5 py-1 text-[11px] text-[var(--dsw-label-tertiary)]">
                    AI 构建插件专属看板
                  </div>
                  {customBoardPlugins.map((pl) => (
                    <button
                      key={pl.id}
                      onClick={() =>
                        handleOpenPluginBoardTab(pl.id, pl.board?.title || pl.name)
                      }
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2.5 cursor-pointer"
                    >
                      <LayoutDashboard size={14} className="text-purple-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-medium truncate">
                          {pl.board?.title || pl.name}
                        </div>
                        <div className="text-[11px] text-[var(--dsw-label-tertiary)] truncate">
                          {pl.description}
                        </div>
                      </div>
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>
        )}

        {/* Center Active Tab Canvas + Toggleable Right Stock Detail Sidebar */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <main className="flex-1 min-w-0 h-full overflow-hidden relative">
            {tabs.map((tab) => {
              const visible = activeTab?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  className={visible ? 'w-full h-full overflow-hidden' : 'hidden'}
                >
                  {tab.kind === 'explorer' && (
                    <MarketExplorerView
                      selectedStock={selectedStock}
                      onSelectStock={handleSelectStock}
                      dbStats={dbStats}
                      poolSummary={thsSummary}
                      onRefreshGlobalStats={refreshGlobalStats}
                      onNavigateTab={(target) => {
                        if (target === 'accounts') openSettings('ths-pool');
                        else addNewTab('screener');
                      }}
                      refreshTrigger={refreshCounter}
                      initialFilterCodes={tab.filterCodes}
                      initialFilterLabel={tab.filterLabel}
                    />
                  )}

                  {tab.kind === 'screener' && (
                    <DualScreenerView
                      tabId={tab.id}
                      initialMode="math"
                      initialFormula={tab.initialFormula}
                      pendingAiPrompt={null}
                      onClearPendingAiPrompt={() => undefined}
                      selectedStock={selectedStock}
                      onSelectStock={handleSelectStock}
                      onNavigateSettings={() => openSettings('models')}
                      onNavigateSkills={() => openOrFocusSingletonTab('plugins')}
                      onOpenExplorerWithCodes={handleOpenExplorerWithCodes}
                      onOpenPluginBoardTab={handleOpenPluginBoardTab}
                      onOpenAutomation={() => openOrFocusSingletonTab('automation')}
                      onRefreshGlobalStats={refreshGlobalStats}
                    />
                  )}

                  {tab.kind === 'session' && tab.sessionId && (
                    <WorkspaceSessionView
                      sessionId={tab.sessionId}
                      workspace={workspaces.find((w) => w.id === tab.workspaceId)}
                      selectedStock={selectedStock}
                      onSelectStock={handleSelectStock}
                      onOpenMathScreenerWithFormula={(formula) => addNewTab('screener', formula)}
                      onOpenExplorerWithCodes={handleOpenExplorerWithCodes}
                      onOpenPluginBoardTab={handleOpenPluginBoardTab}
                      onOpenPluginsHub={() => openOrFocusSingletonTab('plugins')}
                      onOpenAutomation={() => openOrFocusSingletonTab('automation')}
                      onOpenSettings={openSettings}
                      onSessionUpdated={refreshWorkspaces}
                      onRefreshGlobalStats={refreshGlobalStats}
                      initialPrompt={tab.initialPrompt}
                      onConsumeInitialPrompt={() => {
                        setTabs((prev) =>
                          prev.map((t) =>
                            t.id === tab.id ? { ...t, initialPrompt: null } : t,
                          ),
                        );
                      }}
                    />
                  )}

                  {tab.kind === 'plugins' && (
                    <PluginsSkillsView
                      onLaunchSkillInAi={(slashCmd) =>
                        void handleCreateAndOpenSession(
                          activeWorkspaceId || undefined,
                          `${slashCmd} `,
                        )
                      }
                      onBuildWithAiCreator={(creatorSpec) =>
                        void handleCreateAndOpenSession(
                          activeWorkspaceId || undefined,
                          creatorSpec,
                        )
                      }
                      onOpenPluginBoardTab={handleOpenPluginBoardTab}
                    />
                  )}

                  {tab.kind === 'plugin-board' && tab.pluginId && (
                    <PluginBoardView
                      pluginId={tab.pluginId}
                      selectedStock={selectedStock}
                      onSelectStock={handleSelectStock}
                      onRefreshGlobalStats={refreshGlobalStats}
                      onAskAiUpgradePlugin={(pl) =>
                        void handleCreateAndOpenSession(
                          activeWorkspaceId || undefined,
                          `/creator 请帮我优化升级已安装插件 ${pl.id}（${pl.name}）：`,
                        )
                      }
                    />
                  )}

                  {tab.kind === 'automation' && (
                    <AutomationTasksView
                      workspaces={workspaces}
                      onRefreshWorkspaces={refreshWorkspaces}
                      onBuildWithAi={() =>
                        void handleCreateAndOpenSession(
                          activeWorkspaceId || undefined,
                          '/automation-architect ',
                        )
                      }
                    />
                  )}
                </div>
              );
            })}

            {/* Empty State Launcher when all browser tabs are closed */}
            {tabs.length === 0 && (
              <div className="w-full h-full flex flex-col items-center justify-center p-8 select-none">
                <FishLogo size={48} className="text-[var(--dsw-label-tertiary)] opacity-50 mb-4" />
                <h2 className="text-base font-semibold text-[var(--dsw-label-primary)]">
                  打开新工作台标签页
                </h2>
                <p className="text-xs text-[var(--dsw-label-secondary)] mt-1 mb-6">
                  支持多标签并行观察市场、对比不同量化数学模型与挂载工作区 AI 投研会话
                </p>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => addNewTab('explorer')}
                    className="dsh-btn dsh-btn-primary !h-9 !px-4"
                  >
                    <Compass size={14} />
                    <span>打开市场观察与研究</span>
                  </button>
                  <button
                    onClick={() => addNewTab('screener')}
                    className="dsh-btn !h-9 !px-4"
                  >
                    <Calculator size={14} />
                    <span>打开选股工作台</span>
                  </button>
                  <button
                    onClick={() => void handleCreateAndOpenSession()}
                    className="dsh-btn !h-9 !px-4"
                  >
                    <MessageSquare size={14} />
                    <span>新建工作区 AI 会话</span>
                  </button>
                </div>
              </div>
            )}
          </main>

          {/* ==================== 3. TOGGLEABLE RIGHT STOCK DETAIL SIDEBAR ==================== */}
          {rightSidebarOpen && selectedStock && (
            <StockDetailDrawer
              thscode={selectedStock}
              isDark={isDark}
              onClose={() => setRightSidebarOpen(false)}
              onWatchlistChanged={refreshGlobalStats}
              onAskAiWithSkill={handleAskAiWithSkillFromDrawer}
            />
          )}
        </div>
      </div>

      {/* ==================== 4. FLOATING DSH SETTINGS MODAL ==================== */}
      <DshSettingsModal
        open={settingsOpen}
        initialSection={settingsSection}
        onClose={() => setSettingsOpen(false)}
        isDark={isDark}
        onToggleTheme={() => setIsDark((d) => !d)}
        deepseekAccount={deepseekAccount}
        onDeepSeekAccountChange={setDeepSeekAccount}
        thsAccounts={thsAccounts}
        thsSummary={thsSummary}
        activeSyncJob={activeSyncJob}
        onRefreshThsAccounts={refreshThsAccounts}
        dbStats={dbStats}
        onRefreshGlobalStats={refreshGlobalStats}
        updaterState={updaterState}
        onUpdaterStateChanged={setUpdaterState}
        onOpenFullPluginsTab={() => openOrFocusSingletonTab('plugins')}
      />
    </div>
  );
};
