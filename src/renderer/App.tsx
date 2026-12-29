import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutGrid,
  Filter,
  Users,
  Blocks,
  Settings,
  Sun,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Activity,
  DownloadCloud,
} from 'lucide-react';
import type {
  DbCoverageStats,
  SyncProgressEvent,
  ThsAccountView,
  ThsPoolSummary,
  UpdaterState,
} from '../shared/types';
import { StockDetailDrawer } from './components/StockDetailDrawer';
import { AccountPoolView } from './views/AccountPoolView';
import { DualScreenerView } from './views/DualScreenerView';
import { MarketExplorerView } from './views/MarketExplorerView';
import { PluginsSkillsView } from './views/PluginsSkillsView';
import { SettingsUpdaterView } from './views/SettingsUpdaterView';

type NavTab = 'explorer' | 'screener' | 'accounts' | 'harness' | 'settings';

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>('explorer');
  const [screenerInitialMode, setScreenerInitialMode] = useState<'math' | 'ai'>('math');
  const [isDark, setIsDark] = useState<boolean>(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);

  const [selectedStock, setSelectedStock] = useState<string | null>('600519.SH');
  const [dbStats, setDbStats] = useState<DbCoverageStats | null>(null);
  const [accounts, setAccounts] = useState<ThsAccountView[]>([]);
  const [poolSummary, setPoolSummary] = useState<ThsPoolSummary | null>(null);
  const [activeSyncJob, setActiveSyncJob] = useState<SyncProgressEvent | null>(null);
  const [updaterState, setUpdaterState] = useState<UpdaterState | null>(null);
  const [refreshCounter, setRefreshCounter] = useState(0);

  const [pendingAiPrompt, setPendingAiPrompt] = useState<{
    prompt: string;
    stockCode: string | null;
  } | null>(null);

  const refreshGlobalStats = useCallback(async () => {
    const [st, accRes, upSt] = await Promise.all([
      window.fdc.getDbStats(),
      window.fdc.listAccounts(),
      window.fdc.getUpdaterState(),
    ]);
    setDbStats(st);
    setAccounts(accRes.accounts);
    setPoolSummary(accRes.summary);
    setUpdaterState(upSt);
    setRefreshCounter((c) => c + 1);
  }, []);

  const refreshAccounts = useCallback(async () => {
    const accRes = await window.fdc.listAccounts();
    setAccounts(accRes.accounts);
    setPoolSummary(accRes.summary);
  }, []);

  useEffect(() => {
    refreshGlobalStats();
    const unsubSync = window.fdc.onSyncProgress((evt) => {
      setActiveSyncJob(evt);
      if (evt.status === 'completed') {
        refreshGlobalStats();
      }
    });
    const unsubUpdater = window.fdc.onUpdaterState((st) => {
      setUpdaterState(st);
    });
    return () => {
      unsubSync();
      unsubUpdater();
    };
  }, [refreshGlobalStats]);

  useEffect(() => {
    if (isDark) {
      document.body.setAttribute('data-ds-dark-theme', 'true');
    } else {
      document.body.removeAttribute('data-ds-dark-theme');
    }
    window.fdc.setTheme(isDark).catch(() => undefined);
  }, [isDark]);

  const handleAskAiWithSkill = (thscode: string, skillCmd: string, stockName: string) => {
    setSelectedStock(thscode);
    setScreenerInitialMode('ai');
    setActiveTab('screener');
    setPendingAiPrompt({
      prompt: `${skillCmd} 请对 ${stockName} (${thscode}) 进行深度分析与数据核验`,
      stockCode: thscode,
    });
  };

  const handleLaunchSkillFromHub = (slashCommand: string) => {
    setScreenerInitialMode('ai');
    setActiveTab('screener');
    setPendingAiPrompt({
      prompt: `${slashCommand} `,
      stockCode: null,
    });
  };

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: string }> = [
    { id: 'explorer', label: '市场观察与研究', icon: <LayoutGrid size={16} /> },
    { id: 'screener', label: '双模选股工作台', icon: <Filter size={16} />, badge: 'Math+AI' },
    {
      id: 'accounts',
      label: '同花顺并发账号池',
      icon: <Users size={16} />,
      badge: poolSummary ? `${poolSummary.healthyAccounts}/${poolSummary.totalAccounts}` : undefined,
    },
    { id: 'harness', label: '插件与 Skills 中心', icon: <Blocks size={16} /> },
    { id: 'settings', label: '设置与版本更新', icon: <Settings size={16} /> },
  ];

  return (
    <div className="w-full h-full flex overflow-hidden bg-[var(--dsw-bg-base)] text-[var(--dsw-label-primary)]">
      {/* Left DeepSeek Harness Styled Sidebar Rail */}
      <nav
        className={`${
          sidebarCollapsed ? 'w-16' : 'w-56'
        } shrink-0 h-full bg-[var(--dsw-bg-sidebar)] border-r border-[var(--dsw-border)] flex flex-col justify-between transition-all duration-200 select-none`}
      >
        <div>
          {/* Brand Header (Window Drag Area) */}
          <div className="h-10 px-3.5 flex items-center justify-between border-b border-[var(--dsw-border)] app-drag">
            {!sidebarCollapsed && (
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-lg bg-[var(--dsw-brand)] text-white font-bold text-xs flex items-center justify-center shadow-xs">
                  F
                </div>
                <span className="font-semibold text-xs tracking-tight">FDC · 扶摇决策台</span>
              </div>
            )}
            <button
              onClick={() => setSidebarCollapsed((c) => !c)}
              className="p-1.5 rounded-md hover:bg-[var(--dsw-bg-hover)] text-[var(--dsw-label-secondary)] cursor-pointer app-no-drag mx-auto"
              title={sidebarCollapsed ? '展开导航栏' : '折叠导航栏'}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
            </button>
          </div>

          {/* Primary Navigation Items */}
          <div className="p-2.5 space-y-1">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id)}
                  title={sidebarCollapsed ? item.label : undefined}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium cursor-pointer transition ${
                    active
                      ? 'bg-[var(--dsw-bg-active)] text-[var(--dsw-brand-text)] font-semibold'
                      : 'text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className={active ? 'text-[var(--dsw-brand)]' : ''}>{item.icon}</span>
                    {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                  </div>
                  {!sidebarCollapsed && item.badge && (
                    <span className="text-[10.5px] px-1.5 py-0.2 rounded-full bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] tabular-nums">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Bottom Status & Theme Controls */}
        <div className="p-2.5 border-t border-[var(--dsw-border)] space-y-1.5">
          {updaterState?.status === 'available' && !sidebarCollapsed && (
            <button
              onClick={() => setActiveTab('settings')}
              className="w-full px-3 py-2 rounded-xl bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] text-xs font-medium flex items-center gap-2 cursor-pointer"
            >
              <DownloadCloud size={14} />
              <span>发现新版本 v{updaterState.latestVersion}</span>
            </button>
          )}

          <div className="flex items-center justify-between px-2 py-1 text-[11.5px] text-[var(--dsw-label-tertiary)]">
            {!sidebarCollapsed && (
              <span className="font-mono">v{updaterState?.currentVersion || '0.1.0'}</span>
            )}
            <button
              onClick={() => setIsDark((d) => !d)}
              className="p-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] text-[var(--dsw-label-secondary)] cursor-pointer mx-auto"
              title={isDark ? '切换至明亮主题' : '切换至暗色主题'}
            >
              {isDark ? <Sun size={15} /> : <Moon size={15} />}
            </button>
          </div>
        </div>
      </nav>

      {/* Main Content Workspace + Right Deep-Dive Stock Inspector */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Top Window Drag Titlebar (reserves 140px right padding for Windows min/max/close overlay) */}
        <header className="h-10 pl-5 pr-36 border-b border-[var(--dsw-border)] bg-[var(--dsw-bg-sidebar)]/60 flex items-center justify-between shrink-0 app-drag">
          <div className="flex items-center gap-3 text-xs text-[var(--dsw-label-secondary)]">
            <span className="font-semibold text-[var(--dsw-label-primary)]">
              {navItems.find((n) => n.id === activeTab)?.label}
            </span>
            {activeSyncJob?.status === 'running' && (
              <span
                onClick={() => setActiveTab('accounts')}
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] cursor-pointer app-no-drag"
              >
                <Activity size={12} className="animate-pulse" />
                <span>
                  {activeSyncJob.title} ({activeSyncJob.percent}%)
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-[11.5px] text-[var(--dsw-label-tertiary)] app-no-drag">
            {selectedStock && (
              <button
                onClick={() => setSelectedStock(selectedStock)}
                className="hover:text-[var(--dsw-label-primary)] cursor-pointer"
              >
                当前焦点: <span className="font-mono">{selectedStock}</span>
              </button>
            )}
          </div>
        </header>

        {/* Workspace Split Area */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <main className="flex-1 min-w-0 h-full overflow-hidden">
            {activeTab === 'explorer' && (
              <MarketExplorerView
                selectedStock={selectedStock}
                onSelectStock={setSelectedStock}
                dbStats={dbStats}
                poolSummary={poolSummary}
                onRefreshGlobalStats={refreshGlobalStats}
                onNavigateTab={(t) => setActiveTab(t)}
                refreshTrigger={refreshCounter}
              />
            )}

            {activeTab === 'screener' && (
              <DualScreenerView
                initialMode={screenerInitialMode}
                pendingAiPrompt={pendingAiPrompt}
                onClearPendingAiPrompt={() => setPendingAiPrompt(null)}
                selectedStock={selectedStock}
                onSelectStock={setSelectedStock}
                onNavigateSettings={() => setActiveTab('settings')}
                onNavigateSkills={() => setActiveTab('harness')}
                onRefreshGlobalStats={refreshGlobalStats}
              />
            )}

            {activeTab === 'accounts' && (
              <AccountPoolView
                accounts={accounts}
                summary={poolSummary}
                activeJob={activeSyncJob}
                onRefreshAccounts={refreshAccounts}
                onRefreshStats={refreshGlobalStats}
              />
            )}

            {activeTab === 'harness' && (
              <PluginsSkillsView onLaunchSkillInAi={handleLaunchSkillFromHub} />
            )}

            {activeTab === 'settings' && (
              <SettingsUpdaterView
                updaterState={updaterState}
                dbStats={dbStats}
                onUpdaterStateChanged={setUpdaterState}
              />
            )}
          </main>

          {/* Right-Hand Persistent Stock Deep-Dive Drawer on Research & Screener Views */}
          {(activeTab === 'explorer' || activeTab === 'screener') && selectedStock && (
            <StockDetailDrawer
              thscode={selectedStock}
              isDark={isDark}
              onClose={() => setSelectedStock(null)}
              onWatchlistChanged={refreshGlobalStats}
              onAskAiWithSkill={handleAskAiWithSkill}
            />
          )}
        </div>
      </div>
    </div>
  );
};
