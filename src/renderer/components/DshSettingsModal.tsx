import React, { useEffect, useState } from 'react';
import {
  X,
  User,
  Settings,
  Database,
  Sliders,
  KeyRound,
  RefreshCw,
  ExternalLink,
  Plus,
  ChevronRight,
  ChevronDown,
  DownloadCloud,
  Github,
  Sun,
  Moon,
  Check,
} from 'lucide-react';
import type {
  ConfiguredModelProvider,
  DbCoverageStats,
  DeepSeekAccountState,
  FdcPluginManifest,
  LlmRegistrySnapshot,
  SyncProgressEvent,
  ThsAccountView,
  ThsPoolSummary,
  UpdaterState,
} from '../../shared/types';
import { AccountPoolView } from '../views/AccountPoolView';
import { FishLogo } from './DshBrandLogo';

export type SettingsSectionId =
  | 'account'
  | 'general'
  | 'models'
  | 'ths-pool'
  | 'plugins'
  | 'updater';

interface Props {
  open: boolean;
  initialSection?: SettingsSectionId;
  onClose: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
  deepseekAccount: DeepSeekAccountState | null;
  onDeepSeekAccountChange: (st: DeepSeekAccountState) => void;
  thsAccounts: ThsAccountView[];
  thsSummary: ThsPoolSummary | null;
  activeSyncJob: SyncProgressEvent | null;
  onRefreshThsAccounts: () => Promise<void>;
  dbStats: DbCoverageStats | null;
  onRefreshGlobalStats: () => Promise<void>;
  updaterState: UpdaterState | null;
  onUpdaterStateChanged: (st: UpdaterState) => void;
  onOpenFullPluginsTab: () => void;
}

function formatWalletBalance(account: DeepSeekAccountState | null): string {
  const wallets = account?.balance?.normalWallets ?? [];
  const cny = wallets.find((w) => w.currency === 'CNY');
  if (cny) {
    const n = Number(cny.balance);
    return `¥${Number.isFinite(n) ? n.toFixed(2) : cny.balance}`;
  }
  const usd = wallets.find((w) => w.currency === 'USD');
  if (usd) {
    const n = Number(usd.balance);
    return `$${Number.isFinite(n) ? n.toFixed(2) : usd.balance}`;
  }
  return '¥0.00';
}

export const DshSettingsModal: React.FC<Props> = ({
  open,
  initialSection = 'account',
  onClose,
  isDark,
  onToggleTheme,
  deepseekAccount,
  onDeepSeekAccountChange,
  thsAccounts,
  thsSummary,
  activeSyncJob,
  onRefreshThsAccounts,
  dbStats,
  onRefreshGlobalStats,
  updaterState,
  onUpdaterStateChanged,
  onOpenFullPluginsTab,
}) => {
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [llmSnap, setLlmSnap] = useState<LlmRegistrySnapshot | null>(null);
  const [plugins, setPlugins] = useState<FdcPluginManifest[]>([]);

  // Models Add / Edit Provider state (1:1 matching Images 3 & 4)
  const [showAddCard, setShowAddCard] = useState(false);
  const [addMode, setAddMode] = useState<'catalog' | 'custom'>('catalog');
  const [selectedCatalogId, setSelectedCatalogId] = useState('openai');
  const [catalogApiKey, setCatalogApiKey] = useState('');
  const [showCatalogCustomFold, setShowCatalogCustomFold] = useState(false);
  const [catalogBaseUrl, setCatalogBaseUrl] = useState('');
  const [catalogModelsText, setCatalogModelsText] = useState('');

  // Custom API fields
  const [customName, setCustomName] = useState('');
  const [customProtocol, setCustomProtocol] = useState<'openai' | 'anthropic'>('openai');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [customApiKey, setCustomApiKey] = useState('');
  const [customModelsText, setCustomModelsText] = useState('');

  // Editing existing row
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [editApiKey, setEditApiKey] = useState('');
  const [editBaseUrl, setEditBaseUrl] = useState('');
  const [editModelsText, setEditModelsText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection, open]);

  const reloadModelsAndPlugins = async () => {
    const [reg, pl] = await Promise.all([
      window.fdc.getLlmRegistry(),
      window.fdc.listPlugins(),
    ]);
    setLlmSnap(reg);
    setPlugins(pl.plugins);
  };

  useEffect(() => {
    if (!open) return;
    void reloadModelsAndPlugins();
    if (deepseekAccount?.signedIn) {
      void window.fdc.refreshDeepSeekAccount().then(onDeepSeekAccountChange).catch(() => undefined);
    }
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const flash = (text: string) => {
    setNotice(text);
    setTimeout(() => setNotice(null), 3500);
  };

  const selectedPreset =
    llmSnap?.catalogPresets.find((c) => c.id === selectedCatalogId) ||
    llmSnap?.catalogPresets[0];

  const handleSaveCatalogProvider = async () => {
    if (!selectedPreset) return;
    const models = catalogModelsText.trim()
      ? catalogModelsText.split(',').map((s) => s.trim()).filter(Boolean)
      : selectedPreset.defaultModels;

    const snap = await window.fdc.upsertLlmProvider({
      kind: 'catalog',
      providerKey: selectedPreset.id,
      displayName: selectedPreset.id,
      protocol: selectedPreset.protocol,
      baseURL: catalogBaseUrl.trim() || selectedPreset.defaultBaseURL,
      apiKey: catalogApiKey.trim(),
      models,
      setActive: Boolean(catalogApiKey.trim() || selectedPreset.envDetected),
    });
    setLlmSnap(snap);
    setCatalogApiKey('');
    setCatalogBaseUrl('');
    setCatalogModelsText('');
    setShowAddCard(false);
    flash(`已添加模型提供商「${selectedPreset.id}」`);
  };

  const handleSaveCustomProvider = async () => {
    if (!customBaseUrl.trim()) {
      flash('请填写自定义模型 API 的 Base URL');
      return;
    }
    const models = customModelsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const name = customName.trim() || 'custom-api';
    const snap = await window.fdc.upsertLlmProvider({
      kind: 'custom',
      providerKey: name.toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
      displayName: name,
      protocol: customProtocol,
      baseURL: customBaseUrl.trim(),
      apiKey: customApiKey.trim(),
      models: models.length > 0 ? models : ['deepseek-chat'],
      setActive: true,
    });
    setLlmSnap(snap);
    setCustomName('');
    setCustomBaseUrl('');
    setCustomApiKey('');
    setCustomModelsText('');
    setShowAddCard(false);
    flash(`已添加自定义模型提供商「${name}」`);
  };

  const startEditRow = (row: ConfiguredModelProvider) => {
    setEditingProviderId(row.id);
    setEditApiKey('');
    setEditBaseUrl(row.baseURL);
    setEditModelsText(row.models.join(', '));
  };

  const handleSaveEditRow = async (row: ConfiguredModelProvider) => {
    const models = editModelsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const snap = await window.fdc.upsertLlmProvider({
      id: row.id,
      kind: row.kind === 'deepseek-official' ? 'deepseek-official' : (row.kind as 'catalog' | 'custom'),
      providerKey: row.providerKey,
      displayName: row.displayName,
      protocol: row.protocol === 'anthropic' ? 'anthropic' : 'openai',
      baseURL: editBaseUrl.trim() || row.baseURL,
      ...(editApiKey.trim() ? { apiKey: editApiKey.trim() } : {}),
      models: models.length > 0 ? models : row.models,
      setActive: Boolean(editApiKey.trim()) || row.usable,
    });
    setLlmSnap(snap);
    setEditingProviderId(null);
    flash(`已保存「${row.displayName}」配置`);
  };

  const navItems: Array<{ id: SettingsSectionId; label: string; icon: React.ReactNode; badge?: string }> = [
    { id: 'account', label: '账号与余额', icon: <User size={16} /> },
    { id: 'general', label: '通用设置', icon: <Settings size={16} /> },
    { id: 'models', label: '模型', icon: <Database size={16} /> },
    {
      id: 'ths-pool',
      label: '同花顺账号池',
      icon: <KeyRound size={16} />,
      badge: thsSummary ? `${thsSummary.healthyAccounts}/${thsSummary.totalAccounts}` : undefined,
    },
    { id: 'plugins', label: '内置插件', icon: <Sliders size={16} /> },
    {
      id: 'updater',
      label: '检测更新',
      icon: <RefreshCw size={16} />,
      badge: updaterState?.status === 'available' ? 'NEW' : undefined,
    },
  ];

  const isSigningIn =
    deepseekAccount?.phase === 'initializing' ||
    deepseekAccount?.phase === 'waiting-browser' ||
    deepseekAccount?.phase === 'exchanging';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-5 select-none"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`${
          section === 'ths-pool' ? 'w-[1140px] h-[760px]' : 'w-[940px] h-[660px]'
        } max-w-[95vw] max-h-[90vh] rounded-2xl bg-[var(--dsw-bg-layer-2)] border border-[var(--dsw-border-strong)] shadow-2xl flex flex-col overflow-hidden transition-all duration-150`}
      >
        {/* Top Modal Header: "设置" on left, "[打开配置文件] ✕" on right (1:1 matching Images 2, 3, 4) */}
        <div className="px-6 pt-5 pb-3 flex items-center justify-between shrink-0">
          <h2 className="text-[18px] font-semibold tracking-tight text-[var(--dsw-label-primary)]">
            设置
          </h2>
          <div className="flex items-center gap-3">
            <button
              onClick={() => window.fdc.openConfigDir()}
              className="px-3.5 py-1.5 rounded-lg border border-[var(--dsw-border-strong)] text-xs text-[var(--dsw-label-primary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer transition"
            >
              打开配置文件
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)] cursor-pointer"
              aria-label="关闭设置"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Split Body: Left Nav + Right Content */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Navigation Rail */}
          <nav className="w-[210px] shrink-0 px-3.5 py-2 space-y-1 overflow-y-auto">
            {navItems.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setSection(item.id)}
                  className={`w-full px-3.5 py-2.5 rounded-xl flex items-center justify-between text-[13.5px] cursor-pointer transition ${
                    active
                      ? 'bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-primary)] font-medium'
                      : 'text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)]'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                  {item.badge && (
                    <span className="text-[10.5px] px-1.5 py-0.2 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] tabular-nums">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right Pane */}
          <div className="flex-1 min-w-0 overflow-y-auto px-7 py-2 pb-8 select-text">
            {notice && (
              <div className="mb-4 px-4 py-2.5 rounded-xl bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] text-xs font-medium">
                {notice}
              </div>
            )}

            {/* ==================== 1. 账号与余额 (1:1 Replica of Image 2) ==================== */}
            {section === 'account' && (
              <div className="space-y-4 pt-1 max-w-2xl">
                {deepseekAccount?.signedIn ? (
                  <>
                    {/* Identity Card */}
                    <div className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)]/50 p-5 flex items-center justify-between gap-4">
                      <div className="flex items-center gap-3.5 min-w-0">
                        <div className="w-11 h-11 rounded-full overflow-hidden shrink-0 bg-gradient-to-br from-sky-500 to-blue-600 text-white flex items-center justify-center font-bold text-base">
                          {deepseekAccount.profile?.avatarUrl ? (
                            <img
                              src={deepseekAccount.profile.avatarUrl}
                              alt="avatar"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            (deepseekAccount.profile?.name?.[0] || 'D').toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="text-[15px] font-semibold truncate">
                            {deepseekAccount.profile?.name || 'DeepSeek 已认证用户'}
                          </div>
                          <div className="text-xs text-[var(--dsw-label-secondary)] mt-0.5 tabular-nums">
                            {deepseekAccount.profile?.contact || '已通过 DeepSeek 开放平台授权'}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          onClick={() =>
                            window.fdc.openExternal(
                              deepseekAccount.links.accountUrl || 'https://platform.deepseek.com',
                            )
                          }
                          className="text-xs text-[var(--dsw-label-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>更多账号信息</span>
                          <ExternalLink size={12} />
                        </button>
                        <button
                          onClick={async () => {
                            const next = await window.fdc.signOutDeepSeekAccount();
                            onDeepSeekAccountChange(next);
                            await reloadModelsAndPlugins();
                          }}
                          className="px-3 py-1.5 rounded-lg border border-[var(--dsw-border-strong)] text-xs text-red-400 hover:bg-red-500/10 cursor-pointer"
                        >
                          退出登录
                        </button>
                      </div>
                    </div>

                    {/* Wallet Balance Card */}
                    <div className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)]/50 p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <span className="text-sm text-[var(--dsw-label-primary)]">充值余额</span>
                        <span className="text-xl font-bold tabular-nums">
                          {formatWalletBalance(deepseekAccount)}
                        </span>
                      </div>
                      <div className="border-t border-[var(--dsw-border)] pt-3.5 flex items-center justify-between">
                        <span className="text-xs text-[var(--dsw-label-tertiary)]">更多</span>
                        <div className="flex items-center gap-2.5">
                          <button
                            onClick={async () => {
                              const next = await window.fdc.refreshDeepSeekAccount();
                              onDeepSeekAccountChange(next);
                              flash('已同步最新账户余额');
                            }}
                            className="px-3 py-1.5 rounded-lg border border-[var(--dsw-border-strong)] text-xs hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                          >
                            刷新余额
                          </button>
                          <button
                            onClick={() =>
                              window.fdc.openExternal(deepseekAccount.links.usageUrl)
                            }
                            className="px-3.5 py-1.5 rounded-lg border border-[var(--dsw-border-strong)] text-xs hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                          >
                            查询用量
                          </button>
                          <button
                            onClick={() =>
                              window.fdc.openExternal(deepseekAccount.links.topUpUrl)
                            }
                            className="px-4 py-1.5 rounded-lg bg-[var(--dsw-label-primary)] text-[var(--dsw-bg-base)] text-xs font-semibold hover:opacity-90 cursor-pointer"
                          >
                            充值
                          </button>
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  /* Signed Out / PKCE Browser Login Flow */
                  <div className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)]/50 p-6 flex items-center justify-between gap-5">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2.5">
                        <FishLogo size={22} />
                        <span className="text-[15px] font-semibold">登录 DeepSeek 官方账号</span>
                      </div>
                      <p className="text-xs text-[var(--dsw-label-secondary)] leading-relaxed">
                        {isSigningIn
                          ? '已在系统浏览器打开 DeepSeek 官方授权页，请在浏览器内点击确认登录，完成后将自动回调绑定...'
                          : deepseekAccount?.error
                            ? `登录提示：${deepseekAccount.error}`
                            : '使用 DeepSeek 开放平台账号一键授权绑定，免手动复制 API Key 即可直接驱动 AI 选股并实时查看充值余额。'}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {isSigningIn ? (
                        <>
                          {deepseekAccount?.authorizeUrl && (
                            <button
                              onClick={() =>
                                window.fdc.openExternal(deepseekAccount.authorizeUrl!)
                              }
                              className="px-3.5 py-2 rounded-lg border border-[var(--dsw-border-strong)] text-xs hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                            >
                              重新打开授权页
                            </button>
                          )}
                          <button
                            onClick={async () => {
                              const st = await window.fdc.cancelDeepSeekSignIn();
                              onDeepSeekAccountChange(st);
                            }}
                            className="px-3.5 py-2 rounded-lg border border-[var(--dsw-border-strong)] text-xs text-red-400 cursor-pointer"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={async () => {
                            const st = await window.fdc.signInDeepSeekAccount();
                            onDeepSeekAccountChange(st);
                          }}
                          className="px-4 py-2 rounded-lg bg-[var(--dsw-label-primary)] text-[var(--dsw-bg-base)] text-xs font-semibold hover:opacity-90 cursor-pointer"
                        >
                          登录 DeepSeek 账号
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ==================== 2. 模型 (1:1 Replica of Images 3 & 4) ==================== */}
            {section === 'models' && (
              <div className="space-y-4 pt-1 max-w-2xl">
                <div>
                  <h3 className="text-[17px] font-semibold">模型</h3>
                  <p className="text-xs text-[var(--dsw-label-secondary)] mt-1">
                    填入各提供商的 API 密钥即可使用其模型。
                  </p>
                </div>

                {/* Provider Cards List */}
                <div className="space-y-2.5">
                  {(llmSnap?.providers ?? []).map((row) => {
                    const isDefaultActive = llmSnap?.activeProviderId === row.id;
                    const isEditing = editingProviderId === row.id;

                    if (row.kind === 'deepseek-account') {
                      return (
                        <div
                          key={row.id}
                          className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)]/40 px-5 py-4 flex items-center justify-between"
                        >
                          <div className="flex items-center gap-2.5">
                            <span className="text-[14px] font-semibold">DeepSeek 账号</span>
                            {row.usable ? (
                              <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400 font-medium">
                                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                                <span>已登录</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-xs text-[var(--dsw-label-tertiary)]">
                                <span className="w-2 h-2 rounded-full bg-zinc-500" />
                                <span>未登录</span>
                              </span>
                            )}
                            {isDefaultActive && row.usable && (
                              <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                                当前默认
                              </span>
                            )}
                          </div>

                          <div>
                            {row.usable ? (
                              !isDefaultActive && (
                                <button
                                  onClick={async () => {
                                    const next = await window.fdc.selectLlmRoute(row.id);
                                    setLlmSnap(next);
                                  }}
                                  className="px-3 py-1 rounded-lg border border-[var(--dsw-border-strong)] text-xs hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                                >
                                  设为默认
                                </button>
                              )
                            ) : (
                              <button
                                onClick={() => setSection('account')}
                                className="px-3 py-1 rounded-lg border border-[var(--dsw-border-strong)] text-xs hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                              >
                                去登录绑定
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={row.id}
                        className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)]/40 px-5 py-4 space-y-3"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5">
                            <span className="text-[14px] font-semibold">{row.displayName}</span>
                            <span
                              className={`w-2 h-2 rounded-full ${
                                row.usable ? 'bg-emerald-400' : 'bg-zinc-500'
                              }`}
                              title={row.maskedKey}
                            />
                            <span className="text-xs text-[var(--dsw-label-tertiary)] font-mono">
                              {row.maskedKey}
                            </span>
                            {isDefaultActive && row.usable && (
                              <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                                当前默认
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2.5">
                            {row.usable && !isDefaultActive && (
                              <button
                                onClick={async () => {
                                  const next = await window.fdc.selectLlmRoute(row.id);
                                  setLlmSnap(next);
                                }}
                                className="text-xs text-[var(--dsw-label-secondary)] hover:text-[var(--dsw-label-primary)] cursor-pointer"
                              >
                                设为默认
                              </button>
                            )}
                            <button
                              onClick={() =>
                                isEditing ? setEditingProviderId(null) : startEditRow(row)
                              }
                              className="px-3 py-1 rounded-lg border border-[var(--dsw-border-strong)] text-xs hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                            >
                              {isEditing ? '收起' : '编辑'}
                            </button>
                            {!row.builtIn && (
                              <button
                                onClick={async () => {
                                  const next = await window.fdc.removeLlmProvider(row.id);
                                  setLlmSnap(next);
                                }}
                                className="text-xs text-red-400 hover:text-red-300 cursor-pointer px-1"
                              >
                                删除
                              </button>
                            )}
                          </div>
                        </div>

                        {isEditing && (
                          <div className="pt-3 border-t border-[var(--dsw-border)] space-y-3">
                            <div>
                              <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                                API 密钥（当前: {row.maskedKey}）
                              </label>
                              <input
                                type="password"
                                value={editApiKey}
                                onChange={(e) => setEditApiKey(e.target.value)}
                                placeholder="填入新密钥覆盖（留空则保留原密钥）"
                                className="dsh-input w-full font-mono"
                              />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                              <div>
                                <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                                  Base URL
                                </label>
                                <input
                                  value={editBaseUrl}
                                  onChange={(e) => setEditBaseUrl(e.target.value)}
                                  className="dsh-input w-full font-mono"
                                />
                              </div>
                              <div>
                                <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                                  可用模型列表 (逗号分隔)
                                </label>
                                <input
                                  value={editModelsText}
                                  onChange={(e) => setEditModelsText(e.target.value)}
                                  className="dsh-input w-full font-mono"
                                />
                              </div>
                            </div>
                            <div className="flex justify-end gap-2">
                              <button
                                onClick={() => setEditingProviderId(null)}
                                className="px-3.5 py-1.5 rounded-lg border border-[var(--dsw-border-strong)] text-xs cursor-pointer"
                              >
                                取消
                              </button>
                              <button
                                onClick={() => handleSaveEditRow(row)}
                                className="px-4 py-1.5 rounded-lg bg-[var(--dsw-label-primary)] text-[var(--dsw-bg-base)] text-xs font-semibold cursor-pointer"
                              >
                                保存
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* "+ 添加模型提供商" Button or Inline Add Card (1:1 Replica of Image 3 & Image 4) */}
                {!showAddCard ? (
                  <button
                    onClick={() => setShowAddCard(true)}
                    className="w-full py-3.5 rounded-2xl border border-dashed border-[var(--dsw-border-strong)] hover:bg-[var(--dsw-bg-hover)] flex items-center justify-center gap-2 text-sm font-medium cursor-pointer transition"
                  >
                    <Plus size={16} />
                    <span>添加模型提供商</span>
                  </button>
                ) : (
                  <div className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)]/50 p-5 space-y-4">
                    {/* Segmented Switch: 第三方模型提供商 | 自定义模型 API */}
                    <div className="inline-flex p-1 rounded-xl bg-[var(--dsw-bg-layer-3)]">
                      <button
                        onClick={() => setAddMode('catalog')}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
                          addMode === 'catalog'
                            ? 'bg-[var(--dsw-bg-base)] text-[var(--dsw-label-primary)] shadow-xs'
                            : 'text-[var(--dsw-label-secondary)]'
                        }`}
                      >
                        第三方模型提供商
                      </button>
                      <button
                        onClick={() => setAddMode('custom')}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
                          addMode === 'custom'
                            ? 'bg-[var(--dsw-bg-base)] text-[var(--dsw-label-primary)] shadow-xs'
                            : 'text-[var(--dsw-label-secondary)]'
                        }`}
                      >
                        自定义模型 API
                      </button>
                    </div>

                    {addMode === 'catalog' ? (
                      <>
                        <p className="text-xs text-[var(--dsw-label-secondary)]">
                          从内置目录中选择 OpenAI、Anthropic、Kimi 等提供商，填入其 API 密钥即可使用。
                        </p>

                        <div>
                          <label className="text-xs text-[var(--dsw-label-primary)] font-medium block mb-1.5">
                            提供商
                          </label>
                          <select
                            value={selectedCatalogId}
                            onChange={(e) => {
                              setSelectedCatalogId(e.target.value);
                              setCatalogBaseUrl('');
                              setCatalogModelsText('');
                            }}
                            className="dsh-input w-64 !h-9"
                          >
                            {(llmSnap?.catalogPresets ?? []).map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.displayName}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-xs text-[var(--dsw-label-primary)] font-medium block mb-1.5">
                            API 密钥
                          </label>
                          <input
                            type="password"
                            value={catalogApiKey}
                            onChange={(e) => setCatalogApiKey(e.target.value)}
                            placeholder={`留空使用环境认证 (${selectedPreset?.envVars[0] || 'API_KEY'})`}
                            className="dsh-input w-full !h-9 font-mono"
                          />
                          {!catalogApiKey.trim() && (
                            <div
                              className={`text-xs mt-1.5 ${
                                selectedPreset?.envDetected
                                  ? 'text-emerald-400'
                                  : 'text-amber-500'
                              }`}
                            >
                              {selectedPreset?.envDetected
                                ? `已检测到本机环境变量 ${selectedPreset.detectedEnvName}，可直接保存使用。`
                                : `未检测到环境变量。请填写 API 密钥，或设置环境变量 ${selectedPreset?.envVars[0] || ''}。`}
                            </div>
                          )}
                        </div>

                        <div className="border-t border-[var(--dsw-border)] pt-3">
                          <button
                            onClick={() => setShowCatalogCustomFold((v) => !v)}
                            className="text-xs text-[var(--dsw-label-secondary)] hover:text-[var(--dsw-label-primary)] flex items-center gap-1 cursor-pointer"
                          >
                            {showCatalogCustomFold ? (
                              <ChevronDown size={13} />
                            ) : (
                              <ChevronRight size={13} />
                            )}
                            <span>自定义设置</span>
                          </button>

                          {showCatalogCustomFold && (
                            <div className="grid grid-cols-2 gap-3 mt-3">
                              <div>
                                <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                                  自定义 Base URL
                                </label>
                                <input
                                  value={catalogBaseUrl}
                                  onChange={(e) => setCatalogBaseUrl(e.target.value)}
                                  placeholder={selectedPreset?.defaultBaseURL}
                                  className="dsh-input w-full font-mono"
                                />
                              </div>
                              <div>
                                <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                                  模型 ID 列表 (逗号分隔)
                                </label>
                                <input
                                  value={catalogModelsText}
                                  onChange={(e) => setCatalogModelsText(e.target.value)}
                                  placeholder={selectedPreset?.defaultModels.join(', ')}
                                  className="dsh-input w-full font-mono"
                                />
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="flex justify-end gap-2.5 pt-1">
                          <button
                            onClick={() => setShowAddCard(false)}
                            className="px-4 py-1.5 rounded-lg border border-[var(--dsw-border-strong)] text-xs cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            onClick={handleSaveCatalogProvider}
                            className="px-4 py-1.5 rounded-lg bg-[var(--dsw-label-primary)] text-[var(--dsw-bg-base)] text-xs font-semibold cursor-pointer"
                          >
                            保存
                          </button>
                        </div>
                      </>
                    ) : (
                      /* 自定义模型 API */
                      <>
                        <p className="text-xs text-[var(--dsw-label-secondary)]">
                          接入任意兼容 OpenAI Chat Completions 或 Anthropic Messages 协议的私有网关、中转或本地推理服务（如 Ollama / vLLM）。
                        </p>

                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="text-xs font-medium block mb-1">提供商显示名称</label>
                            <input
                              value={customName}
                              onChange={(e) => setCustomName(e.target.value)}
                              placeholder="例如：my-vllm-gateway"
                              className="dsh-input w-full"
                            />
                          </div>
                          <div>
                            <label className="text-xs font-medium block mb-1">接口协议规范</label>
                            <select
                              value={customProtocol}
                              onChange={(e) => setCustomProtocol(e.target.value as any)}
                              className="dsh-input w-full"
                            >
                              <option value="openai">OpenAI 兼容 (/chat/completions)</option>
                              <option value="anthropic">Anthropic 兼容 (/v1/messages)</option>
                            </select>
                          </div>
                        </div>

                        <div>
                          <label className="text-xs font-medium block mb-1">Base URL</label>
                          <input
                            value={customBaseUrl}
                            onChange={(e) => setCustomBaseUrl(e.target.value)}
                            placeholder="例如：https://api.example.com/v1"
                            className="dsh-input w-full font-mono"
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="text-xs font-medium block mb-1">API 密钥</label>
                            <input
                              type="password"
                              value={customApiKey}
                              onChange={(e) => setCustomApiKey(e.target.value)}
                              placeholder="sk-..."
                              className="dsh-input w-full font-mono"
                            />
                          </div>
                          <div>
                            <label className="text-xs font-medium block mb-1">
                              模型 ID (逗号分隔)
                            </label>
                            <input
                              value={customModelsText}
                              onChange={(e) => setCustomModelsText(e.target.value)}
                              placeholder="deepseek-v3, qwen-max"
                              className="dsh-input w-full font-mono"
                            />
                          </div>
                        </div>

                        <div className="flex justify-end gap-2.5 pt-1">
                          <button
                            onClick={() => setShowAddCard(false)}
                            className="px-4 py-1.5 rounded-lg border border-[var(--dsw-border-strong)] text-xs cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            onClick={handleSaveCustomProvider}
                            className="px-4 py-1.5 rounded-lg bg-[var(--dsw-label-primary)] text-[var(--dsw-bg-base)] text-xs font-semibold cursor-pointer"
                          >
                            保存
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ==================== 3. 同花顺账号池 ==================== */}
            {section === 'ths-pool' && (
              <div className="-mx-5 -my-2">
                <AccountPoolView
                  accounts={thsAccounts}
                  summary={thsSummary}
                  activeJob={activeSyncJob}
                  onRefreshAccounts={onRefreshThsAccounts}
                  onRefreshStats={onRefreshGlobalStats}
                />
              </div>
            )}

            {/* ==================== 4. 通用设置 ==================== */}
            {section === 'general' && (
              <div className="space-y-4 pt-1 max-w-2xl">
                <div>
                  <h3 className="text-[17px] font-semibold">通用设置</h3>
                  <p className="text-xs text-[var(--dsw-label-secondary)] mt-1">
                    调整界面外观、本地 DuckDB 金融数仓与演示样本库。
                  </p>
                </div>

                <div className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)]/40 p-5 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium">界面主题风格</div>
                    <div className="text-xs text-[var(--dsw-label-secondary)] mt-0.5">
                      当前为 DeepSeek Harness {isDark ? '深色碳灰' : '浅色蓝灰'}主题
                    </div>
                  </div>
                  <button onClick={onToggleTheme} className="dsh-btn">
                    {isDark ? <Sun size={14} /> : <Moon size={14} />}
                    <span>切换为{isDark ? '浅色' : '深色'}外观</span>
                  </button>
                </div>

                <div className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)]/40 p-5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-medium">本地 DuckDB 数仓路径</div>
                      <div className="text-xs text-[var(--dsw-label-secondary)] mt-0.5">
                        当前标的 {dbStats?.tickerCount ?? 0} 只 · 日K{' '}
                        {dbStats?.dailyBarCount?.toLocaleString() ?? 0} 行
                      </div>
                    </div>
                    <button
                      onClick={async () => {
                        await window.fdc.seedDemoData();
                        await onRefreshGlobalStats();
                        flash('已重新载入 30 只 A 股行业龙头演示样本集');
                      }}
                      className="dsh-btn"
                    >
                      重置演示样本库
                    </button>
                  </div>
                  <div className="text-xs font-mono text-[var(--dsw-label-tertiary)] break-all">
                    {dbStats?.dbPath || '--'}
                  </div>
                </div>
              </div>
            )}

            {/* ==================== 5. 内置插件 ==================== */}
            {section === 'plugins' && (
              <div className="space-y-4 pt-1 max-w-2xl">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-[17px] font-semibold">内置插件</h3>
                    <p className="text-xs text-[var(--dsw-label-secondary)] mt-1">
                      控制向 AI 投研会话挂载的数据源、确定性筛选器与交付卡片插件。
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      onClose();
                      onOpenFullPluginsTab();
                    }}
                    className="dsh-btn"
                  >
                    打开完整插件与 SKILL.md 编辑器 →
                  </button>
                </div>

                <div className="space-y-2.5">
                  {plugins.map((pl) => (
                    <div
                      key={pl.id}
                      className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)]/40 px-5 py-3.5 flex items-center justify-between gap-4"
                    >
                      <div>
                        <div className="text-sm font-semibold flex items-center gap-2">
                          <span>{pl.name}</span>
                          <span className="text-[11px] font-mono text-[var(--dsw-label-tertiary)]">
                            {pl.id}
                          </span>
                        </div>
                        <div className="text-xs text-[var(--dsw-label-secondary)] mt-0.5">
                          {pl.description}
                        </div>
                      </div>

                      <button
                        onClick={async () => {
                          const next = await window.fdc.togglePlugin(pl.id, !pl.enabled);
                          setPlugins(next);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer border transition flex items-center gap-1.5 shrink-0 ${
                          pl.enabled
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                            : 'border-[var(--dsw-border-strong)] text-[var(--dsw-label-tertiary)]'
                        }`}
                      >
                        {pl.enabled && <Check size={12} />}
                        <span>{pl.enabled ? '已启用' : '已停用'}</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ==================== 6. 检测更新 ==================== */}
            {section === 'updater' && (
              <div className="space-y-4 pt-1 max-w-2xl">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-[17px] font-semibold">检测更新</h3>
                    <p className="text-xs text-[var(--dsw-label-secondary)] mt-1">
                      通过 GitHub Releases (<code className="font-mono">mimizmi/fdc</code>) 检测并安装最新正式版。
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() =>
                        window.fdc.openExternal(
                          updaterState?.repoUrl || 'https://github.com/mimizmi/fdc',
                        )
                      }
                      className="dsh-btn"
                    >
                      <Github size={13} />
                      <span>GitHub 仓库</span>
                    </button>
                    <button
                      disabled={updaterState?.status === 'checking'}
                      onClick={async () => {
                        const st = await window.fdc.checkForUpdates();
                        onUpdaterStateChanged(st);
                      }}
                      className="dsh-btn dsh-btn-primary"
                    >
                      <RefreshCw
                        size={13}
                        className={updaterState?.status === 'checking' ? 'animate-spin' : ''}
                      />
                      <span>立即检查更新</span>
                    </button>
                  </div>
                </div>

                <div className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)]/40 p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="space-y-0.5">
                      <div className="text-sm font-semibold">
                        当前客户端版本：v{updaterState?.currentVersion || '0.1.0'}
                      </div>
                      <div className="text-xs text-[var(--dsw-label-secondary)]">
                        {updaterState?.message || '点击右上角「立即检查更新」连接 GitHub Releases。'}
                      </div>
                    </div>

                    {updaterState?.status === 'available' && (
                      <button
                        onClick={async () => {
                          const st = await window.fdc.downloadUpdate();
                          onUpdaterStateChanged(st);
                        }}
                        className="dsh-btn dsh-btn-primary"
                      >
                        <DownloadCloud size={14} />
                        <span>下载 v{updaterState.latestVersion}</span>
                      </button>
                    )}

                    {updaterState?.status === 'downloaded' && (
                      <button
                        onClick={() => window.fdc.installUpdate()}
                        className="dsh-btn dsh-btn-primary"
                      >
                        <DownloadCloud size={14} />
                        <span>立即重启并安装</span>
                      </button>
                    )}
                  </div>

                  {updaterState?.status === 'downloading' && (
                    <div className="w-full h-2 rounded-full bg-[var(--dsw-bg-layer-3)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--dsw-brand)] transition-all"
                        style={{ width: `${updaterState.downloadPercent ?? 0}%` }}
                      />
                    </div>
                  )}

                  {updaterState?.releaseNotes && (
                    <pre className="p-3.5 rounded-xl bg-[var(--dsw-bg-base)] border border-[var(--dsw-border)] text-xs whitespace-pre-wrap font-sans text-[var(--dsw-label-secondary)]">
                      {updaterState.releaseNotes}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
