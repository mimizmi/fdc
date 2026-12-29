import React, { useState } from 'react';
import {
  PanelLeft,
  MessageSquarePlus,
  Clock,
  LayoutGrid,
  Search,
  SlidersHorizontal,
  FolderPlus,
  Folder,
  ChevronRight,
  ChevronDown,
  MoreHorizontal,
  Download,
  Compass,
  Calculator,
  Trash2,
  Edit3,
  FolderOpen,
  Pin,
  Sparkles,
} from 'lucide-react';
import type {
  DeepSeekAccountState,
  FdcPluginManifest,
  UpdaterState,
  WorkspaceFolder,
  WorkspaceSessionSummary,
} from '../../shared/types';
import { DshBrandWordmark, FishLogo } from './DshBrandLogo';
import type { SettingsSectionId } from './DshSettingsModal';

interface Props {
  collapsed: boolean;
  onToggleCollapse: () => void;
  workspaces: WorkspaceFolder[];
  sessions: WorkspaceSessionSummary[];
  activeSessionId: string | null;
  activeWorkspaceId: string | null;
  deepseekAccount: DeepSeekAccountState | null;
  updaterState: UpdaterState | null;
  isDark: boolean;
  onToggleTheme: () => void;
  onNewSession: (workspaceId?: string) => void;
  onOpenSessionTab: (sessionId: string) => void;
  onOpenSpecialTab: (kind: 'explorer' | 'screener' | 'plugins' | 'automation') => void;
  customBoardPlugins?: FdcPluginManifest[];
  onOpenPluginBoardTab?: (pluginId: string, title?: string) => void;
  onOpenSettings: (section?: SettingsSectionId) => void;
  onCreateWorkspace: (name: string) => Promise<void>;
  onPickLocalWorkspace: () => Promise<void>;
  onToggleWorkspaceExpand: (ws: WorkspaceFolder) => Promise<void>;
  onRenameWorkspace: (id: string, name: string) => Promise<void>;
  onDeleteWorkspace: (id: string) => Promise<void>;
  onRenameSession: (id: string, title: string) => Promise<void>;
  onTogglePinSession: (id: string, pinned: boolean) => Promise<void>;
  onDeleteSession: (id: string) => Promise<void>;
  onSeedDemoData: () => Promise<void>;
}

// 4-petal sparkle/plugin glyph matching Image 1 "插件" icon
const FourPetalPluginIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none">
    <path
      d="M10 2.5C11.2 2.5 12 4.3 12 6.5C12 7.2 12.8 8 13.5 8C15.7 8 17.5 8.8 17.5 10C17.5 11.2 15.7 12 13.5 12C12.8 12 12 12.8 12 13.5C12 15.7 11.2 17.5 10 17.5C8.8 17.5 8 15.7 8 13.5C8 12.8 7.2 12 6.5 12C4.3 12 2.5 11.2 2.5 10C2.5 8.8 4.3 8 6.5 8C7.2 8 8 7.2 8 6.5C8 4.3 8.8 2.5 10 2.5Z"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
  </svg>
);

export const DshLeftSidebar: React.FC<Props> = ({
  collapsed,
  onToggleCollapse,
  workspaces,
  sessions,
  activeSessionId,
  activeWorkspaceId,
  deepseekAccount,
  updaterState,
  isDark,
  onToggleTheme,
  onNewSession,
  onOpenSessionTab,
  onOpenSpecialTab,
  customBoardPlugins = [],
  onOpenPluginBoardTab,
  onOpenSettings,
  onCreateWorkspace,
  onPickLocalWorkspace,
  onToggleWorkspaceExpand,
  onRenameWorkspace,
  onDeleteWorkspace,
  onRenameSession,
  onTogglePinSession,
  onDeleteSession,
  onSeedDemoData,
}) => {
  const [topMenu, setTopMenu] = useState<'app' | 'edit' | null>(null);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showFilterMenu, setShowFilterMenu] = useState(false);
  const [showAddWsPopover, setShowAddWsPopover] = useState(false);
  const [newWsName, setNewWsName] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [onlyPinnedSessions, setOnlyPinnedSessions] = useState(false);

  const [wsMenuId, setWsMenuId] = useState<string | null>(null);
  const [renamingWsId, setRenamingWsId] = useState<string | null>(null);
  const [renameWsText, setRenameWsText] = useState('');

  const [sessMenuId, setSessMenuId] = useState<string | null>(null);
  const [renamingSessId, setRenamingSessId] = useState<string | null>(null);
  const [renameSessText, setRenameSessText] = useState('');

  // Collapsed 52px Rail Mode
  if (collapsed) {
    return (
      <aside className="w-[52px] shrink-0 h-full bg-[var(--dsw-bg-sidebar)] border-r border-[var(--dsw-border)] flex flex-col items-center justify-between py-2 select-none z-20">
        <div className="flex flex-col items-center gap-2.5">
          <button
            onClick={onToggleCollapse}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)] cursor-pointer app-no-drag"
            title="展开左侧边栏"
          >
            <PanelLeft size={17} />
          </button>

          <button
            onClick={() => onNewSession(activeWorkspaceId || undefined)}
            className="w-8 h-8 rounded-lg flex items-center justify-center bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-primary)] hover:opacity-90 cursor-pointer"
            title="新会话"
          >
            <MessageSquarePlus size={16} />
          </button>

          <button
            onClick={() => onOpenSpecialTab('plugins')}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
            title="插件与 Skills"
          >
            <FourPetalPluginIcon size={17} />
          </button>

          <button
            onClick={() => onOpenSpecialTab('automation')}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
            title="自动化任务"
          >
            <Clock size={16} />
          </button>

          <button
            onClick={() => onOpenSpecialTab('explorer')}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
            title="市场观察与研究"
          >
            <Compass size={16} />
          </button>

          <button
            onClick={() => onOpenSpecialTab('screener')}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
            title="选股工作台"
          >
            <Calculator size={16} />
          </button>
        </div>

        <button
          data-fdc-open-settings
          onClick={() => onOpenSettings('account')}
          className="w-8 h-8 rounded-full overflow-hidden flex items-center justify-center bg-sky-500/20 text-sky-400 font-bold text-xs cursor-pointer hover:ring-2 ring-[var(--dsw-brand)]"
          title="打开设置"
        >
          {deepseekAccount?.profile?.avatarUrl ? (
            <img
              src={deepseekAccount.profile.avatarUrl}
              alt="avatar"
              className="w-full h-full object-cover"
            />
          ) : (
            <FishLogo size={16} />
          )}
        </button>
      </aside>
    );
  }

  const q = searchText.trim().toLowerCase();
  const filteredWorkspaces = workspaces.filter((ws) => {
    if (!q) return true;
    if (ws.name.toLowerCase().includes(q)) return true;
    return sessions.some(
      (s) =>
        s.workspaceId === ws.id &&
        (s.title.toLowerCase().includes(q) || s.lastPreview.toLowerCase().includes(q)),
    );
  });

  const userName = deepseekAccount?.signedIn
    ? deepseekAccount.profile?.name || 'DeepSeek 用户'
    : '未登录 · 设置';

  return (
    <aside className="w-[260px] shrink-0 h-full bg-[var(--dsw-bg-sidebar)] border-r border-[var(--dsw-border)] flex flex-col select-none z-20 relative">
      {/* Top Caption Menu Bar: [ | ]  应用  编辑  (1:1 matching Image 1 top row) */}
      <div className="h-[38px] px-3 flex items-center gap-1 app-drag shrink-0">
        <button
          onClick={onToggleCollapse}
          className="w-7 h-7 rounded-md flex items-center justify-center text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)] cursor-pointer app-no-drag"
          title="收起左侧栏"
        >
          <PanelLeft size={16} />
        </button>

        <div className="relative app-no-drag">
          <button
            onClick={() => setTopMenu((m) => (m === 'app' ? null : 'app'))}
            className="px-2.5 py-1 rounded-md text-[13px] text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)] cursor-pointer"
          >
            应用
          </button>
          {topMenu === 'app' && (
            <div
              onMouseLeave={() => setTopMenu(null)}
              className="absolute left-0 top-full mt-1 w-52 rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl p-1.5 z-50 text-xs"
            >
              <button
                onClick={() => {
                  setTopMenu(null);
                  onOpenSpecialTab('explorer');
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
              >
                新建「市场观察与研究」标签
              </button>
              <button
                onClick={() => {
                  setTopMenu(null);
                  onOpenSpecialTab('screener');
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
              >
                新建「选股工作台」标签
              </button>
              <button
                onClick={() => {
                  setTopMenu(null);
                  onNewSession(activeWorkspaceId || undefined);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
              >
                新建「工作区 AI 会话」
              </button>
              <div className="my-1 border-t border-[var(--dsw-border)]" />
              <button
                onClick={() => {
                  setTopMenu(null);
                  window.fdc.openConfigDir();
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
              >
                打开本地配置与数仓目录
              </button>
              <button
                onClick={() => window.fdc.quitApp()}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] text-red-400 cursor-pointer"
              >
                退出 FDC
              </button>
            </div>
          )}
        </div>

        <div className="relative app-no-drag">
          <button
            onClick={() => setTopMenu((m) => (m === 'edit' ? null : 'edit'))}
            className="px-2.5 py-1 rounded-md text-[13px] text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)] cursor-pointer"
          >
            编辑
          </button>
          {topMenu === 'edit' && (
            <div
              onMouseLeave={() => setTopMenu(null)}
              className="absolute left-0 top-full mt-1 w-48 rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl p-1.5 z-50 text-xs"
            >
              <button
                onClick={() => {
                  setTopMenu(null);
                  onOpenSettings('general');
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
              >
                打开设置浮窗...
              </button>
              <button
                onClick={() => {
                  setTopMenu(null);
                  onToggleTheme();
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
              >
                切换至{isDark ? '浅色' : '深色'}主题
              </button>
              <button
                onClick={async () => {
                  setTopMenu(null);
                  await onSeedDemoData();
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
              >
                重置 30 股演示样本数据
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ==================== PART 1: TOP-LEFT (Brand + New Session + Plugins / Automation / More) ==================== */}
      <div className="px-3.5 pt-2.5 pb-2 shrink-0 space-y-3">
        <div className="px-1">
          <DshBrandWordmark />
        </div>

        {/* Full-width rounded pill "新会话" button matching Image 1 */}
        <button
          onClick={() => onNewSession(activeWorkspaceId || undefined)}
          className="w-full h-9 rounded-lg bg-[var(--dsw-bg-layer-3)] hover:brightness-110 border border-[var(--dsw-border)] flex items-center justify-center gap-2 text-[13.5px] font-medium text-[var(--dsw-label-primary)] cursor-pointer transition"
        >
          <MessageSquarePlus size={15} />
          <span>新会话</span>
        </button>

        {/* Clean borderless action rows: 插件 / 自动化任务 / 更多 */}
        <div className="space-y-0.5 pt-0.5">
          <button
            onClick={() => onOpenSpecialTab('plugins')}
            className="w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-[13.5px] text-[var(--dsw-label-primary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer transition"
          >
            <span className="text-[var(--dsw-label-secondary)]">
              <FourPetalPluginIcon size={17} />
            </span>
            <span>插件</span>
          </button>

          <button
            onClick={() => onOpenSpecialTab('automation')}
            className="w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-[13.5px] text-[var(--dsw-label-primary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer transition"
          >
            <Clock size={16} className="text-[var(--dsw-label-secondary)]" />
            <span>自动化任务</span>
          </button>

          <div className="relative">
            <button
              onClick={() => setShowMoreMenu((v) => !v)}
              className="w-full px-2.5 py-2 rounded-xl flex items-center gap-2.5 text-[13.5px] text-[var(--dsw-label-primary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer transition"
            >
              <LayoutGrid size={16} className="text-[var(--dsw-label-secondary)]" />
              <span>更多</span>
            </button>

            {showMoreMenu && (
              <div
                onMouseLeave={() => setShowMoreMenu(false)}
                className="absolute left-2 top-full mt-1 w-56 rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl p-1.5 z-40 text-xs space-y-0.5"
              >
                <div className="px-2.5 py-1 text-[11px] text-[var(--dsw-label-tertiary)]">
                  在居中多标签栏新建面板
                </div>
                <button
                  onClick={() => {
                    setShowMoreMenu(false);
                    onOpenSpecialTab('explorer');
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2 cursor-pointer"
                >
                  <Compass size={14} className="text-[var(--dsw-brand)]" />
                  <span>市场观察与研究</span>
                </button>
                <button
                  onClick={() => {
                    setShowMoreMenu(false);
                    onOpenSpecialTab('screener');
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2 cursor-pointer"
                >
                  <Calculator size={14} className="text-emerald-400" />
                  <span>选股工作台 (数学 + AI)</span>
                </button>
                {customBoardPlugins.length > 0 && onOpenPluginBoardTab && (
                  <>
                    <div className="my-1 border-t border-[var(--dsw-border)]" />
                    <div className="px-2.5 py-1 text-[11px] text-[var(--dsw-label-tertiary)]">
                      AI 构建插件看板
                    </div>
                    {customBoardPlugins.map((pl) => (
                      <button
                        key={pl.id}
                        onClick={() => {
                          setShowMoreMenu(false);
                          onOpenPluginBoardTab(pl.id, pl.board?.title || pl.name);
                        }}
                        className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2 cursor-pointer"
                      >
                        <FourPetalPluginIcon size={14} />
                        <span className="truncate">{pl.board?.title || pl.name}</span>
                      </button>
                    ))}
                  </>
                )}
                <div className="my-1 border-t border-[var(--dsw-border)]" />
                <button
                  onClick={() => {
                    setShowMoreMenu(false);
                    onOpenSettings('ths-pool');
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2 cursor-pointer"
                >
                  <Sparkles size={14} className="text-amber-400" />
                  <span>同花顺账号池与并发同步</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ==================== PART 2: MIDDLE-LEFT (工作区 Workspaces & Mounted Sessions) ==================== */}
      <div className="flex-1 flex flex-col min-h-0 px-3 pt-2 overflow-hidden">
        {/* Section Header: 工作区  🔍  sliders  folder+ */}
        <div className="px-2.5 py-1.5 flex items-center justify-between shrink-0 relative">
          <span className="text-[12.5px] font-medium text-[var(--dsw-label-tertiary)]">工作区</span>
          <div className="flex items-center gap-1 text-[var(--dsw-label-secondary)]">
            <button
              onClick={() => setShowSearch((v) => !v)}
              className={`p-1 rounded-md hover:bg-[var(--dsw-bg-hover)] cursor-pointer ${
                showSearch ? 'text-[var(--dsw-brand)]' : ''
              }`}
              title="搜索工作目录与会话"
            >
              <Search size={14} />
            </button>
            <button
              onClick={() => setShowFilterMenu((v) => !v)}
              className={`p-1 rounded-md hover:bg-[var(--dsw-bg-hover)] cursor-pointer ${
                onlyPinnedSessions ? 'text-[var(--dsw-brand)]' : ''
              }`}
              title="筛选与视图选项"
            >
              <SlidersHorizontal size={14} />
            </button>
            <button
              onClick={() => setShowAddWsPopover((v) => !v)}
              className="p-1 rounded-md hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
              title="创建或挂载工作目录"
            >
              <FolderPlus size={14} />
            </button>
          </div>

          {showFilterMenu && (
            <div
              onMouseLeave={() => setShowFilterMenu(false)}
              className="absolute right-2 top-full mt-1 w-44 rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl p-1.5 z-40 text-xs"
            >
              <button
                onClick={() => {
                  setOnlyPinnedSessions((v) => !v);
                  setShowFilterMenu(false);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center justify-between cursor-pointer"
              >
                <span>仅显示置顶会话</span>
                {onlyPinnedSessions && <span className="text-[var(--dsw-brand)]">✓</span>}
              </button>
            </div>
          )}

          {showAddWsPopover && (
            <div className="absolute left-2 right-2 top-full mt-1 rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl p-2.5 z-40 space-y-2">
              <div className="text-xs font-semibold">新建策略工作目录</div>
              <input
                autoFocus
                value={newWsName}
                onChange={(e) => setNewWsName(e.target.value)}
                onKeyDown={async (e) => {
                  if (e.key === 'Enter' && newWsName.trim()) {
                    await onCreateWorkspace(newWsName.trim());
                    setNewWsName('');
                    setShowAddWsPopover(false);
                  }
                }}
                placeholder="例如：红利高股息组合"
                className="dsh-input w-full !h-7 !text-xs"
              />
              <div className="flex items-center justify-between gap-1.5">
                <button
                  onClick={async () => {
                    setShowAddWsPopover(false);
                    await onPickLocalWorkspace();
                  }}
                  className="dsh-btn !h-7 !px-2 !text-[11.5px]"
                >
                  <FolderOpen size={12} />
                  <span>挂载本机文件夹</span>
                </button>
                <div className="flex gap-1">
                  <button
                    onClick={() => setShowAddWsPopover(false)}
                    className="dsh-btn !h-7 !px-2 !text-[11.5px]"
                  >
                    取消
                  </button>
                  <button
                    onClick={async () => {
                      if (!newWsName.trim()) return;
                      await onCreateWorkspace(newWsName.trim());
                      setNewWsName('');
                      setShowAddWsPopover(false);
                    }}
                    className="dsh-btn dsh-btn-primary !h-7 !px-2.5 !text-[11.5px]"
                  >
                    创建
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {showSearch && (
          <div className="px-2 pb-1.5 shrink-0">
            <input
              autoFocus
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="过滤工作目录或会话..."
              className="dsh-input w-full !h-7 !text-xs"
            />
          </div>
        )}

        {/* Scrollable Workspace Folder & Session Tree */}
        <div className="flex-1 overflow-y-auto space-y-0.5 pr-0.5 pb-3">
          {filteredWorkspaces.map((ws) => {
            const wsSessions = sessions.filter(
              (s) =>
                s.workspaceId === ws.id &&
                (!onlyPinnedSessions || s.pinned) &&
                (!q ||
                  ws.name.toLowerCase().includes(q) ||
                  s.title.toLowerCase().includes(q) ||
                  s.lastPreview.toLowerCase().includes(q)),
            );
            const isActiveWs = activeWorkspaceId === ws.id;

            return (
              <div key={ws.id} className="space-y-0.5">
                {/* Folder Row (1:1 matching Image 1: Folder icon swaps to chevron on hover, trailing ... and (+)) */}
                <div
                  className={`group relative flex items-center justify-between px-2.5 py-2 rounded-xl cursor-pointer transition ${
                    isActiveWs
                      ? 'bg-[var(--dsw-bg-layer-3)]/85 text-[var(--dsw-label-primary)]'
                      : 'hover:bg-[var(--dsw-bg-hover)] text-[var(--dsw-label-primary)]'
                  }`}
                  onClick={() => onToggleWorkspaceExpand(ws)}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span className="w-4 h-4 flex items-center justify-center text-[var(--dsw-label-secondary)] shrink-0">
                      <span className="group-hover:hidden">
                        {ws.expanded ? <ChevronDown size={14} /> : <Folder size={15} />}
                      </span>
                      <span className="hidden group-hover:inline">
                        {ws.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </span>
                    </span>

                    {renamingWsId === ws.id ? (
                      <input
                        autoFocus
                        value={renameWsText}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setRenameWsText(e.target.value)}
                        onBlur={async () => {
                          if (renameWsText.trim()) await onRenameWorkspace(ws.id, renameWsText);
                          setRenamingWsId(null);
                        }}
                        onKeyDown={async (e) => {
                          if (e.key === 'Enter') {
                            if (renameWsText.trim()) await onRenameWorkspace(ws.id, renameWsText);
                            setRenamingWsId(null);
                          }
                        }}
                        className="dsh-input !h-6 !px-1.5 !text-xs w-full"
                      />
                    ) : (
                      <span className="text-[13.5px] truncate">{ws.name}</span>
                    )}
                  </div>

                  {/* Trailing Hover Controls: ••• and (+) New Session in this Workspace */}
                  <div
                    className="hidden group-hover:flex items-center gap-1 shrink-0 ml-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => setWsMenuId((cur) => (cur === ws.id ? null : ws.id))}
                      className="p-1 rounded-md text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)] cursor-pointer"
                      title="工作目录操作"
                    >
                      <MoreHorizontal size={14} />
                    </button>
                    <button
                      onClick={() => onNewSession(ws.id)}
                      className="p-1 rounded-md text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)] cursor-pointer"
                      title={`在「${ws.name}」下新建挂载会话`}
                    >
                      <MessageSquarePlus size={14} />
                    </button>
                  </div>

                  {wsMenuId === ws.id && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      onMouseLeave={() => setWsMenuId(null)}
                      className="absolute right-2 top-full mt-1 w-44 rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl p-1.5 z-40 text-xs"
                    >
                      <button
                        onClick={() => {
                          setWsMenuId(null);
                          onNewSession(ws.id);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2 cursor-pointer"
                      >
                        <MessageSquarePlus size={12} />
                        <span>新建挂载会话</span>
                      </button>
                      <button
                        onClick={() => {
                          setWsMenuId(null);
                          setRenamingWsId(ws.id);
                          setRenameWsText(ws.name);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2 cursor-pointer"
                      >
                        <Edit3 size={12} />
                        <span>重命名目录</span>
                      </button>
                      <button
                        onClick={() => {
                          setWsMenuId(null);
                          window.fdc.openFolder(ws.folderPath);
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center gap-2 cursor-pointer"
                      >
                        <FolderOpen size={12} />
                        <span>在资源管理器打开</span>
                      </button>
                      {workspaces.length > 1 && (
                        <button
                          onClick={async () => {
                            setWsMenuId(null);
                            await onDeleteWorkspace(ws.id);
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] text-red-400 flex items-center gap-2 cursor-pointer"
                        >
                          <Trash2 size={12} />
                          <span>移除工作目录</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Mounted Sessions under this Workspace Folder */}
                {(ws.expanded || Boolean(q)) && (
                  <div className="pl-6 pr-1 space-y-0.5">
                    {wsSessions.map((sess) => {
                      const isCurrent = activeSessionId === sess.id;
                      return (
                        <div
                          key={sess.id}
                          onClick={() => onOpenSessionTab(sess.id)}
                          className={`group/sess relative px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-1.5 cursor-pointer transition text-[12.5px] ${
                            isCurrent
                              ? 'bg-[var(--dsw-bg-active)] text-[var(--dsw-brand-text)] font-medium'
                              : 'text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)]'
                          }`}
                        >
                          {renamingSessId === sess.id ? (
                            <input
                              autoFocus
                              value={renameSessText}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setRenameSessText(e.target.value)}
                              onBlur={async () => {
                                if (renameSessText.trim()) {
                                  await onRenameSession(sess.id, renameSessText);
                                }
                                setRenamingSessId(null);
                              }}
                              onKeyDown={async (e) => {
                                if (e.key === 'Enter') {
                                  if (renameSessText.trim()) {
                                    await onRenameSession(sess.id, renameSessText);
                                  }
                                  setRenamingSessId(null);
                                }
                              }}
                              className="dsh-input !h-6 !px-1.5 !text-xs w-full"
                            />
                          ) : (
                            <div className="flex items-center gap-1.5 min-w-0">
                              {sess.pinned && (
                                <Pin size={11} className="text-[var(--dsw-brand)] shrink-0" />
                              )}
                              <span className="truncate">{sess.title}</span>
                            </div>
                          )}

                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setSessMenuId((cur) => (cur === sess.id ? null : sess.id));
                            }}
                            className="hidden group-hover/sess:inline-flex p-0.5 rounded hover:bg-[var(--dsw-bg-layer-3)] cursor-pointer shrink-0"
                          >
                            <MoreHorizontal size={13} />
                          </button>

                          {sessMenuId === sess.id && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              onMouseLeave={() => setSessMenuId(null)}
                              className="absolute right-1 top-full mt-1 w-36 rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl p-1 z-40 text-xs"
                            >
                              <button
                                onClick={() => {
                                  setSessMenuId(null);
                                  setRenamingSessId(sess.id);
                                  setRenameSessText(sess.title);
                                }}
                                className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                              >
                                重命名会话
                              </button>
                              <button
                                onClick={async () => {
                                  setSessMenuId(null);
                                  await onTogglePinSession(sess.id, !sess.pinned);
                                }}
                                className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                              >
                                {sess.pinned ? '取消置顶' : '置顶会话'}
                              </button>
                              <button
                                onClick={async () => {
                                  setSessMenuId(null);
                                  await onDeleteSession(sess.id);
                                }}
                                className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] text-red-400 cursor-pointer"
                              >
                                删除会话
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {wsSessions.length === 0 && ws.expanded && (
                      <button
                        onClick={() => onNewSession(ws.id)}
                        className="w-full text-left px-2.5 py-1 text-[11.5px] text-[var(--dsw-label-tertiary)] hover:text-[var(--dsw-brand-text)] cursor-pointer"
                      >
                        + 新建此工作区会话
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ==================== PART 3: BOTTOM-LEFT (Account/Settings Modal Trigger + New Version Pill) ==================== */}
      <div className="px-3 py-2.5 border-t border-[var(--dsw-border)] flex items-center justify-between gap-2 shrink-0">
        <button
          data-fdc-open-settings
          onClick={() => onOpenSettings('account')}
          className="flex items-center gap-2.5 px-2 py-1.5 rounded-xl hover:bg-[var(--dsw-bg-hover)] min-w-0 flex-1 cursor-pointer transition text-left"
          title="打开设置浮窗（DeepSeek 账号、同花顺账号池、多模型提供商、更新）"
        >
          <div className="w-7 h-7 rounded-full overflow-hidden shrink-0 bg-gradient-to-br from-sky-500 to-blue-600 text-white flex items-center justify-center font-bold text-xs">
            {deepseekAccount?.profile?.avatarUrl ? (
              <img
                src={deepseekAccount.profile.avatarUrl}
                alt="avatar"
                className="w-full h-full object-cover"
              />
            ) : deepseekAccount?.signedIn ? (
              (userName[0] || 'D').toUpperCase()
            ) : (
              <FishLogo size={15} />
            )}
          </div>
          <span className="text-[13px] font-medium truncate text-[var(--dsw-label-primary)]">
            {userName}
          </span>
        </button>

        <button
          onClick={() => onOpenSettings('updater')}
          className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 shrink-0 cursor-pointer border transition ${
            updaterState?.status === 'available' || updaterState?.status === 'downloaded'
              ? 'border-[#4176e6]/60 bg-[#4176e6]/12 text-[#6ea1ff] hover:bg-[#4176e6]/20'
              : 'border-[var(--dsw-border)] text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)]'
          }`}
          title="检查或安装 GitHub 新版本"
        >
          <Download size={12} />
          <span>
            {updaterState?.status === 'available' || updaterState?.status === 'downloaded'
              ? '新版本'
              : `v${updaterState?.currentVersion || '0.2.0'}`}
          </span>
        </button>
      </div>
    </aside>
  );
};
